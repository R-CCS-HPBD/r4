# ADR-136: MCP-contributed workflow templates are pinned declarations compiled to the native DAG

**Status:** Accepted (2026-12-23; F-31 design decision under the standing delegated design authority). This record accepts a contract only. No runtime contribution mechanism is implemented by this record.
**Date:** 2026-12-23
**Relates to:** F-31 (MCP-contributed workflow templates), D-08 (workflow DAG semantics and execution), F-09 (immutable workflow identity), [ADR-021](021-workflow-model-unification.md) (canonical workflow execution model), [ADR-061](061-mini-rivault-sandbox-profiles.md) (sandbox profiles), [ADR-074](074-uploaded-step-code-runs-sandboxed.md) (step-code trust boundary), [ADR-098](098-session-and-mcp-hosts.md) (MCP host and `mcp-trusted` executor), [ADR-105](105-umrs-agent-capability-layer.md) (workflow plan/commit and typed parameters), [ADR-113](113-workflow-versions.md) (immutable workflow versions and digests), [ADR-128](128-umrs-client-and-r4-separation.md) (R4/UMRS ownership).

## Context

The design still leaves **Workflow definition ownership** open: R4 authors the
workflow/DAG format, UMRS executes it, and the way job templates from MCP
servers plug into that format is unspecified (`docs/R4-UMRS-DESIGN.md:353`).
F-31 is therefore an open design question, not a request to expose a new way
to run code.

The existing bundled templates are not such a contract. The module docstring
at `r4/src/r4/agent/templates/__init__.py:8-14` describes bundled
`WorkflowDefinition`-shaped dictionaries with `name`, `description`,
`parameters`, and ordered `steps`; the JSON files are starter workflows loaded
from the R4 package. They have no package identity, content pin, trust
declaration, or MCP contribution manifest. They must remain valid and
unchanged.

There are two related representations to keep distinct. R4's
`r4/src/r4/agent/models.py` provides the authoring-shaped `WorkflowDefinition`,
`WorkflowStep`, `WorkflowInput`, and `WorkflowOutput`, including `tool_name`,
`config`, `inputs`, `outputs`, and `depends_on`. ADR-021 makes
`umrs/pipeline_sdk/workflow.py` (`WorkflowDefinition`/`StepSpec`) the canonical
**execution** model. The R4 shape is an authoring/interchange representation,
not permission to start a second scheduler or a second durable job store.
UMRS remains the execution authority.

An MCP package is outside the R4 and UMRS trust domains until its identity and
content have been verified. A package can contain Python, shell commands,
installation hooks, or a tool server. Reading a workflow declaration must not
import that package, run its installer, discover tools by calling a live
server, or evaluate a template language. Conversely, a declarative workflow
must not silently become an arbitrary code-upload mechanism.

The decision needed before implementation is consequently a closed, typed
manifest and a deterministic compiler. The compiler produces the existing
native workflow DAG; it does not execute the resulting DAG. Execution, when a
later task implements it, uses the existing UMRS workflow runner, MCP broker,
job store, and sandbox policy.

## Decision

### D-1. One contribution format, one native execution authority

R4 owns the versioned `mcp_workflow_template` manifest schema and the pure
conversion algorithm. UMRS owns admission, registration, immutable workflow
versions, authorization, scheduling, execution, and run records. An MCP server
may supply a signed package and tool schemas; it is not an orchestrator and
cannot grant itself permission to run a workflow.

Version 1 of the manifest describes calls to **one** pinned MCP server. A
step names a tool from that server's signed, pinned schema. The converter
emits the R4 `WorkflowDefinition`-shaped authoring DAG and its deterministic
lowering to the UMRS `WorkflowDefinition`/`StepSpec` native DAG. The latter is
the only execution DAG. The fixed MCP step adapter named below is platform
code, not package code; it is an implementation leg of F-31-I1, not a new
workflow engine.

The existing bundled template loader and its JSON files are not reinterpreted
as MCP manifests. A bundled template has no implicit package, server, trust,
or digest defaults. An MCP manifest must explicitly declare every field in
this ADR.

### D-2. The manifest is closed and typed

The manifest is a UTF-8 JSON object with exactly these top-level members:

| Member | Type | Required meaning |
|---|---|---|
| `schema_version` | string | Exactly `"1"`; a different major or minor schema is unsupported. |
| `kind` | string | Exactly `"mcp_workflow_template"`. |
| `template` | object | `name`, `version`, and `digest`; the stable template identity and content pin. |
| `package` | object | `name`, `version`, `digest`, `manifest_digest`, and `verification`; the complete contributing package pin and its trust proof. |
| `description` | string | Non-blank human/agent-readable purpose, inputs, and products. |
| `parameters` | object | A closed JSON Schema object for scalar/structured run parameters. |
| `inputs` | array | Named, typed file-list inputs; no implicit local paths. |
| `tools` | object | Closed input/output JSON Schemas for every referenced MCP tool, pinned by the package. |
| `steps` | array | Typed MCP calls and explicit DAG edges. |
| `outputs` | array | Named projections of declared step outputs. |
| `trust` | object | Required server identity, sandbox profile, egress, mounts, credentials mode, and tool allowlist. |

Unknown members at any level are errors, including members that look like an
`entrypoint`, `command`, `script`, `shell`, `install`, `postinstall`,
`requirements`, `callback`, `url`, or environment override. There is no
`additionalProperties: true` escape hatch. JSON duplicate keys, non-finite
numbers, non-JSON values, and non-UTF-8 input are errors. Version 1 has no
conditional expressions, loops, dynamic tool names, external `$ref`, or
user-supplied schema extensions.

The following is an illustrative, schema-shaped example. Its digest and
signature values are placeholders for the format, not a usable package or a
claim that a server exists.

```json
{
  "schema_version": "1",
  "kind": "mcp_workflow_template",
  "template": {
    "name": "document_summary",
    "version": "1.0.0",
    "digest": "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
  },
  "package": {
    "name": "example-mcp-workflows",
    "version": "2.1.0",
    "digest": "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "manifest_digest": "sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    "verification": {
      "method": "registry-ed25519",
      "key_id": "example-key-v1",
      "signature": "base64-signature-over-the-digest-attestation"
    }
  },
  "description": "Extract text from supplied document objects and summarise it.",
  "parameters": {
    "type": "object",
    "additionalProperties": false,
    "required": ["language"],
    "properties": {
      "language": {"type": "string", "enum": ["en", "ja"]},
      "top_k": {"type": "integer", "minimum": 1, "maximum": 50, "default": 5}
    }
  },
  "inputs": [
    {
      "name": "source_files",
      "type": "file_list",
      "required": true,
      "media_type": "application/octet-stream"
    }
  ],
  "tools": {
    "documents.extract": {
      "input_schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["files"],
        "properties": {
          "files": {"type": "array", "items": {"type": "string"}},
          "language": {"type": "string"}
        }
      },
      "output_schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["text", "text_key"],
        "properties": {
          "text": {"type": "string"},
          "text_key": {"type": "string"}
        }
      }
    },
    "documents.summarise": {
      "input_schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["text", "top_k"],
        "properties": {
          "text": {"type": "string"},
          "top_k": {"type": "integer"}
        }
      },
      "output_schema": {
        "type": "object",
        "additionalProperties": false,
        "required": ["summary_key"],
        "properties": {"summary_key": {"type": "string"}}
      }
    }
  },
  "steps": [
    {
      "id": "extract",
      "description": "Extract text from the supplied objects.",
      "tool": "documents.extract",
      "depends_on": [],
      "arguments": {
        "files": {"$input": "source_files"},
        "language": {"$param": "language"}
      },
      "outputs": [
        {"name": "text", "type": "string", "path": "/text"},
        {"name": "text_file", "type": "file", "path": "/text_key"}
      ]
    },
    {
      "id": "summarise",
      "description": "Summarise the extracted text.",
      "tool": "documents.summarise",
      "depends_on": ["extract"],
      "arguments": {
        "text": {"$step": "extract", "output": "text"},
        "top_k": {"$param": "top_k"}
      },
      "outputs": [
        {"name": "summary_file", "type": "file", "path": "/summary_key"}
      ]
    }
  ],
  "outputs": [
    {
      "name": "summary",
      "type": "file",
      "from_step": "summarise",
      "from_output": "summary_file",
      "required": true
    }
  ],
  "trust": {
    "server_id": "example-mcp",
    "sandbox_profile": "mcp-trusted",
    "tools": ["documents.extract", "documents.summarise"],
    "egress_allowlist": [],
    "mounts": [],
    "credentials": "none"
  }
}
```

`template.name` and each step/input/output/tool name are non-empty ASCII
identifiers matching `[a-z][a-z0-9_.-]{0,127}`; step IDs additionally must be
unique and must not collide with reserved native names. `template.version`
and `package.version` are exact SemVer 2.0 versions without build metadata.
Version ranges, `latest`, a moving branch or tag, and an unpinned URL are not
identities.

`parameters` supports only an object schema with `properties`, `required`,
`additionalProperties: false`, and the scalar/structured constructs `type`,
`description`, `default`, `enum`, `minimum`, `maximum`, `minItems`,
`maxItems`, and `items`. Supported property types are `string`, `integer`,
`number`, `boolean`, `array`, and `object`; nested objects must also be
closed. `$ref`, `oneOf`, `anyOf`, `allOf`, `not`, `patternProperties`,
`additionalProperties` schemas, and arbitrary format handlers are rejected.
Every default is checked against its declared type and constraints. A
required parameter cannot have a default that silently makes it optional.

Each `inputs` item has exactly `name`, `type`, `required`, and optional
`media_type`, `min_items`, and `max_items`. Version 1 supports only
`type: "file_list"`: an ordered array of UMRS object keys, not host paths,
URLs, shell expansions, or package-relative files. `input_files` is the one
name that may be populated through the existing native trigger field; other
input names are ordinary declared parameters. Reserved platform parameters
(`project_id` and `mcp_tools`) cannot be redefined.

Each `tools` entry has exactly `input_schema` and `output_schema`, both closed
JSON Schemas using the same restricted subset. The set of keys must equal the
`trust.tools` allowlist and must exactly match the signed package manifest's
tool schemas. A live MCP `tools/list` response is never an input to conversion.

Each step has exactly `id`, `description`, `tool`, `depends_on`, `arguments`,
and `outputs`. `depends_on` is required, including `[]` for a root. `arguments`
is a JSON object whose leaves are either literal JSON values or one of these
closed reference objects:

```json
[
  {"$param": "top_k"},
  {"$input": "source_files"},
  {"$step": "extract", "output": "text"}
]
```

A reference object has no sibling members. Literal strings are never scanned
for Jinja, JavaScript, shell, or `${...}` evaluation. Arrays retain their
order; object keys are canonicalized. A `$step` reference must name an earlier
or later declared step, name one of that step's declared outputs, and have a
matching explicit `depends_on` edge. Data references never create hidden
edges.

A step output has exactly `name`, `type`, and `path`. `path` is a JSON Pointer
into the pinned tool result, not JSONPath, Python, or a shell expression.
Version 1 supports `string`, `integer`, `number`, `boolean`, `object`,
`array`, and `file`. A `file` pointer must resolve to a string containing an
UMRS object key returned by the tool; the converter does not fetch or trust a
package-supplied object. A top-level output has exactly `name`, `type`,
`from_step`, `from_output`, and `required`, and must select a declared step
output. Version 1 final outputs must be `type: "file"`; scalar/object outputs
may be intermediate values until the native final-output contract grows a
corresponding type.

### D-3. Version and digest pins are mandatory

There are three distinct pins, and none can replace another:

1. **Package version and package digest.** `package.version` is the exact
   published package version. `package.digest` is
   `sha256:<64-lowercase-hex>` over the complete package archive bytes,
   including its MCP manifest, tool schemas, and every non-template
   declarative asset. The `mcp_workflow_template` manifest is a separate
   contribution artifact and MUST NOT be embedded in that archive; this
   keeps the package and template digest calculations acyclic. The archive
   is content-addressed; a registry name or version alone is not sufficient.
2. **MCP manifest digest.** `package.manifest_digest` is the SHA-256 digest
   of the exact shipped MCP manifest bytes. It binds the server identity,
   tool schemas, and trust metadata used by the converter. The signed
   package attestation must cover both package digest and manifest digest.
3. **Template version and template digest.** `template.version` becomes the
   native workflow version. `template.digest` is SHA-256 over the RFC 8785
   canonical JSON representation of the complete contribution manifest with
   both `template.digest` and `package.verification.signature` omitted (the
   keys are removed, not set to null). The signature is therefore never an
   input to its own digest. To construct a contribution, compute this digest
   first, restore `template.digest`, then sign a canonical, domain-separated
   attestation containing all three digests (package, MCP manifest, and
   template), the verification method, and the key id, and place the resulting
   signature in `package.verification.signature`. To verify, remove those two
   fields, recompute and compare the template digest, and verify the signature
   over that attestation before conversion. Because the template is external
   to the package archive and its signature is excluded from the digest input,
   the pins are constructible without a circular dependency.

Only SHA-256 and the named `registry-ed25519` verification method are in
version 1. The registry's trusted public key must already be pinned by UMRS
policy; a key supplied by the package cannot establish its own trust root.
The signature, key id, package digest, manifest digest, and template digest
must all verify before conversion. A missing, malformed, mismatched, or
unsupported pin is a hard error. There is no warning-only or best-effort mode.

The converter also computes a native definition digest over canonical native
`workflow.json` bytes. Registration records that digest together with the
three source pins and the converter schema/version in the existing workflow
catalog/provenance metadata. This extends the ADR-113 immutable version and
`source_sha256` discipline; it does not create a second workflow registry.
Re-conversion of the same verified inputs with the same converter version
must produce byte-identical native JSON and the same native digest.

Package archives are read as data only. Absolute paths, `..` components,
duplicate archive names, symlinks, device files, and archive entries outside
the declared package root are rejected. The converter never runs package
installation, dependency resolution, build hooks, imports, entry points, or
scripts, and never substitutes a dependency range for a content pin.

### D-4. Trust and sandbox requirements are part of the declaration

`trust.server_id` is an existing UMRS MCP registry identity, not a URL. The
registry entry must bind that identity to the verified package and its exact
version/digests. `trust.tools` is an explicit allowlist; every step tool must
be in it and no undeclared tool may be called. Tool names and arguments are
still checked by UMRS authorization at execution time.

Version 1 requires exactly:

- `sandbox_profile: "mcp-trusted"` for the contributing MCP server;
- an explicit `egress_allowlist` (empty means no egress), which must be a
  subset of the registry/site policy and is never widened by the template;
- explicit `mounts` (empty in version 1), with no host socket, home directory,
  credential directory, or arbitrary package path;
- `credentials: "none"`; secrets, tokens, connection JSON, and environment
  passthrough are forbidden manifest content. A future brokered-credential
  mode requires its own ADR and cannot be inferred from a tool argument.

The MCP server executes only through the existing UMRS MCP broker and the
ADR-061/ADR-098 `mcp-trusted` host/profile, with its declared egress and
mounts enforced by the host. The workflow's file-producing steps use the
existing scheduler-managed workflow-job isolation and approved step policy;
`mcp-trusted` is not a blanket exemption for workflow code. No direct vLLM,
LiteLLM, S3, Postgres, host Podman, or scheduler access is granted by a
manifest.

Conversion is an offline, unprivileged operation and does not prove that a
site has a suitable host. Registration/activation and execution must
independently fail closed if the required trusted host, profile, egress
policy, or tool authorization is unavailable. A missing profile can never
cause fallback to `in_process`, a local subprocess, or an unconfined MCP
server.

### D-5. Conversion and execution are separate operations

The converter is a pure function of the verified manifest, the verified
package metadata, the converter version, and an explicit server-owned native
registration context (the native `source` descriptor and fixed adapter
version). It performs no network I/O, MCP calls, model calls, filesystem
writes outside its caller-provided output, clock reads, random ID generation,
or package execution. It returns either a complete native definition plus a
conversion report, or a structured error with a JSON path and reason. It never
returns a partial DAG for registration.

Execution is a later, separately authorized operation. It resolves run
parameters and object keys through the existing UMRS trigger path, invokes
only the fixed platform MCP adapter through the existing broker, and records
ordinary native step results and output keys. This ADR does not claim that
such an adapter or contribution endpoint exists today.

Conversion is declarative and occurs **without executing package-supplied scripts**.
It neither imports package modules nor invokes an MCP tool.

## Conversion semantics

The following mapping is normative. “R4 DAG” means the existing
`r4.agent.models.WorkflowDefinition` serialization used for authoring and
interchange. “UMRS DAG” means the existing
`umrs.pipeline_sdk.workflow.WorkflowDefinition` and `StepSpec` serialization
(`workflow.json`) that ADR-021 designates for execution. Producing the R4 DAG
is not starting R4's local `WorkflowExecutor`; F-31 execution is through UMRS
only.

### 1. Validate and normalize before emitting anything

1. Parse strict JSON and check the closed schema, size/depth limits, names,
   exact versions, and all three digest pins. Verify the signed attestation
   and the package, MCP-manifest, and template bytes before trusting any tool
   schema.
2. Check the package's declared server and tool schemas against `trust` and
   `tools`. Reject every unsupported declaration instead of dropping it.
3. Canonicalize object keys, preserve array order for file lists and argument
   arrays, sort `depends_on` lists, and sort generated parameter/input/output
   declarations by name. Steps are emitted in lexicographic ID order; this is
   only a serialization rule and never an execution dependency.
4. Validate all references, types, required values, output pointers, and the
   complete graph. Only then construct either DAG. Any error aborts both
   outputs and any registration transaction.

The conversion report contains the source pins, converter version, native
digest, and a step/output mapping. It contains no tool result, secret, or
run-specific value.

### 2. Parameters map to native parameter declarations

For each property of `parameters.properties`, the R4 DAG gets one
`WorkflowInput` in `WorkflowDefinition.inputs`:

| Manifest declaration | R4 `WorkflowInput` | UMRS native representation |
|---|---|---|
| `name` | `name` unchanged | Key in `parameter_schema.properties` |
| `type: string` | `input_type: "string"` | JSON Schema `type: "string"` |
| `type: integer` | `input_type: "int"` | JSON Schema `type: "integer"` |
| `type: number` | `input_type: "float"` | JSON Schema `type: "number"` |
| `type: boolean` | `input_type: "bool"` | JSON Schema `type: "boolean"` |
| `type: array` / `object` | `input_type: "list"` / `"dict"` | Same closed JSON Schema |
| `required` | `required` unchanged | Name in `parameter_schema.required` |
| `default` | `default` after type checking | Same JSON default |
| `description` | `description` unchanged | Same schema description |

The complete closed schema is retained as native `parameter_schema`; it is
not reduced to the older R4 `kind` convention. UMRS remains authoritative for
run-time JSON Schema validation, and the existing R4 pre-check can inspect
that same schema. No parameter is read from an environment variable or from
an MCP server during conversion.

A `$param` reference in a step argument becomes a typed reference in the R4
step's `config.arguments` and in the fixed adapter's native `config.arguments`.
The adapter resolves it only at execution from the validated run parameter
object. It is not string interpolation and cannot change a tool name, server,
entrypoint, routing hint, credential, or sandbox field.

### 3. File inputs map to native staged inputs

Each file-list declaration also gets an R4 `WorkflowInput` with
`input_type: "file_list"`, the same `required` and description metadata, and
an UMRS schema property of the form:

```json
{"type": "array", "items": {"type": "string"}}
```

For every step whose arguments contain `$input: "name"`, the corresponding
UMRS `StepSpec.stage_inputs.params` contains `name`, with duplicates removed
and names sorted. The existing native trigger/staging path supplies and
validates the object keys. A root step receives only its declared inputs; a
child receives only its declared inputs and declared parent outputs. There
is no implicit “all input files” fan-in.

The special name `input_files` maps to the existing native trigger
`input_files` field and is merged into the same declared parameter. Other
names are supplied in the trigger's parameter object. The converter never
turns a file name into a host path, a presigned URL, a shell word, or a
package asset. Missing, extra, wrongly typed, or unauthorized object keys
are execution-time refusals, not empty-list defaults.

### 4. Steps and dependencies map to the existing DAG fields

For each manifest step, the R4 DAG emits a `WorkflowStep` with:

- `id` and `description` unchanged;
- `step_type: "mcp_call"` (`StepType.MCP_CALL`);
- `tool_name` equal to the declared tool, never a package-supplied callable;
- `config: {"server_id": trust.server_id, "arguments": <typed arguments>}`;
- `inputs` derived from the `$param`, `$input`, and `$step` references, with
  `source` values naming the parameter, input, or producing step/output;
- `outputs` as `WorkflowOutput(name, output_type, from_step=id)` declarations;
- `depends_on` equal to the validated, sorted manifest edge list.

The UMRS DAG emits one `StepSpec` per step with `name=id`, the same explicit
`depends_on`, and a **constant platform-owned** entrypoint:

```text
umrs.pipeline_sdk.templates.mcp_step:MCPStep
```

That entrypoint is emitted by the converter, never read from the manifest.
The step config contains only `server_id`, `tool`, `arguments`, and the
validated output projections. `MCPStep` is a future built-in adapter in the
existing UMRS pipeline SDK; it is not a package entrypoint and is not a second
DAG runner. Until F-31-I1 supplies and registers that adapter, the converted
DAG is a validated native artifact but is not executable as an MCP workflow.
The converter must not import the adapter to make conversion succeed.

Every `depends_on` entry must name a declared step, must not be the step
itself, and the resulting graph must be acyclic. Roots explicitly say `[]`.
The converter never infers a chain from declaration order, never adds an edge
merely because two steps share a parameter, and never uses the legacy
`execution.parallel` shorthand. A `$step` data reference without its explicit
edge is an error. Native DAG validation is run on the emitted structure, but
it does not execute or import any step.

A stable topological ordering, with lexicographic step ID as the tie-breaker,
is used only for deterministic reports and serialization. Parallelism,
retries, scheduling, cancellation, and durable-job attempts remain native
UMRS concerns; the manifest cannot set them.

### 5. Outputs map to native step results and output keys

For each step output, the R4 DAG retains a `WorkflowOutput` with the declared
`name`, `output_type`, and `from_step`. The UMRS fixed adapter receives a
declarative projection containing the same name, type, and JSON Pointer.
At execution, the adapter validates the projected value against the pinned
tool output schema:

- scalar and structured values become the native step result's structured
  value (`StepResult.extra` in UMRS, or `StepResult.output` in the R4
  authoring result), available only to explicitly dependent steps;
- a `file` projection must yield an approved UMRS object key, which the
  adapter places in native `StepResult.output_keys`. Existing native
  `ExecutionOutputs` therefore reports the producing step and key; no new
  output store is introduced.

A top-level manifest output becomes an R4 `WorkflowDefinition.outputs` entry
whose `from_step` and output name identify the source. In the UMRS DAG it is
a final-output projection from that step's `output_keys`, and the native
`WorkflowDefinition.output.return_type` is `"file"` (with
`embedding_vector_size: 0`). The manifest alias is metadata, not permission
to rename or copy an object. The conversion report records the alias to
`(from_step, output_key)` mapping; the native output API remains the source
of truth for actual keys.

A top-level output must reference a declared file output, and its producing
step must be reachable from the graph roots. Missing output pointers,
non-string file keys, undeclared outputs, unsupported final scalar outputs,
and attempts to select a value from a step not named in `depends_on` are
conversion errors. No output is fabricated when a tool omits a value.

### 6. Deterministic native shape

For the illustrative manifest, the relevant R4 authoring DAG fragment is
conceptually the following. The R4 model's normal identity/run metadata is
omitted here; the native registration envelope, not this authoring fragment,
carries `version` and `parameter_schema`:

```json
{
  "name": "document_summary",
  "description": "Extract text from supplied document objects and summarise it.",
  "inputs": [
    {"name": "language", "type": "string", "required": true},
    {"name": "top_k", "type": "int", "required": false, "default": 5},
    {"name": "source_files", "type": "file_list", "required": true}
  ],
  "steps": [
    {
      "id": "extract",
      "step_type": "mcp_call",
      "tool_name": "documents.extract",
      "depends_on": [],
      "config": {
        "server_id": "example-mcp",
        "arguments": {
          "files": {"$input": "source_files"},
          "language": {"$param": "language"}
        }
      },
      "outputs": [
        {"name": "text", "type": "string", "from_step": "extract"},
        {"name": "text_file", "type": "file", "from_step": "extract"}
      ]
    },
    {
      "id": "summarise",
      "step_type": "mcp_call",
      "tool_name": "documents.summarise",
      "depends_on": ["extract"],
      "config": {
        "server_id": "example-mcp",
        "arguments": {
          "text": {"$step": "extract", "output": "text"},
          "top_k": {"$param": "top_k"}
        }
      },
      "outputs": [
        {"name": "summary_file", "type": "file", "from_step": "summarise"}
      ]
    }
  ],
  "outputs": [
    {"name": "summary", "type": "file", "from_step": "summarise"}
  ]
}
```

The corresponding UMRS `workflow.json` has the same `name`, `version`,
`description`, closed `parameter_schema`, the explicit server-owned `source`
descriptor from the conversion context (never a package path), and
`output: {"return_type": "file", "embedding_vector_size": 0}`. Its steps have
this form:

```json
{
  "name": "summarise",
  "entrypoint": "umrs.pipeline_sdk.templates.mcp_step:MCPStep",
  "depends_on": ["extract"],
  "config": {
    "server_id": "example-mcp",
    "tool": "documents.summarise",
    "arguments": {
      "text": {"$step": "extract", "output": "text"},
      "top_k": {"$param": "top_k"}
    },
    "output_projections": [
      {"name": "summary_file", "type": "file", "path": "/summary_key"}
    ]
  },
  "stage_inputs": {"params": [], "prefixes": []}
}
```

The actual native registration path supplies `source` and the site-approved
execution/routing policy; neither is a package-controlled field. The caller
must supply the source descriptor and fixed adapter version as conversion
context, and admission must bind the approved policy before activation. An
unsafe native default is never a substitute for that context, and the MCP
adapter must be present and authorized.

### 7. Failure and reproducibility rules

The converter rejects, rather than repairs, unpinned packages, unpinned
templates, unsupported schema features, unknown tools, missing trust fields,
unknown arguments, type mismatches, missing edges, cycles, invalid pointers,
unsupported output kinds, and any request for code execution. Errors are
stable and path-qualified (for example, `/steps/1/arguments/text`), and no
partial native definition is registered.

Given the same canonical manifest, verified package bytes, trusted key id,
converter version, and native registration context, conversion is
byte-for-byte reproducible. It cannot
consult the current time, a live MCP server, a model, a mutable registry
“latest” pointer, or the host environment. A changed package, schema, trust
policy, or converter version produces a new conversion report and requires a
new native version/digest according to the existing workflow registration
rules.

## Alternatives Considered

- **Run the package's `entry_point`, setup hook, or generated Python.** Rejected:
  it puts package code in the conversion/UMRS trust domain and violates the
  uploaded-step boundary. Package code is never needed to read a declaration.
- **Let an MCP server return an arbitrary `workflow.json` or shell template.**
  Rejected: it would bypass the closed schema, digest/trust checks, native
  admission policy, and the prohibition on package-supplied scripts.
- **Create an MCP-specific DAG, scheduler, job store, or R4-local execution
  lane.** Rejected: ADR-021 and ADR-075 require one native execution authority;
  the R4 object here is authoring/interchange data and UMRS executes the DAG.
- **Discover tools and schemas from a live MCP server during conversion.**
  Rejected: discovery is mutable, can have side effects, and makes the same
  manifest produce different graphs. Signed package schemas are the input;
  live authorization remains an execution concern.
- **Accept `latest`, version ranges, mutable tags, or digest-less packages.**
  Rejected: replay and review would not identify the same content. All pins
  are mandatory and mismatch fails closed.
- **Infer dependencies from array order or data references.** Rejected: an
  apparently harmless reorder could change execution and hide a data edge.
  Explicit `depends_on` is required and checked against references.
- **Permit arbitrary JSON Schema, Jinja, JSONPath, or JavaScript expressions.**
  Rejected: they make type checking and deterministic, non-executing
  conversion undefined. Version 1 uses the restricted schema and JSON Pointer
  only.
- **Treat `mcp-trusted` as permission for arbitrary workflow code or mounts.**
  Rejected: the profile applies to the MCP server; workflow jobs retain their
  native scheduler and sandbox policy, with no implicit credentials or egress.

## Consequences

### Positive

- MCP contributions become reviewable, typed, replayable data rather than a
  new code-execution path.
- Package, manifest, template, and native definition identities are
  independently auditable, and immutable native workflow versions remain
  compatible with ADR-113.
- Explicit edges and typed mappings make the graph shown to a user the graph
  submitted to UMRS, while preserving native parallelism and durable jobs.
- Offline conversion is deterministic and testable without credentials, a
  live MCP server, a deployment, or a second workflow engine.
- Trust and sandbox failures are explicit refusals instead of unsafe fallback.

### Cost / negative

- Version 1 intentionally supports one pinned server, a restricted JSON
  Schema subset, explicit file-list inputs, and file final outputs only.
  Multi-server composition, brokered credentials, dynamic expressions, and
  richer final values need later decisions.
- A platform-owned `MCPStep` adapter and registry/provenance integration are
  required before the converted DAG can execute. Until then, conversion is
  useful for validation and review, not a runnable feature.
- Package signatures and content-addressed distribution add operational work
  for MCP publishers and UMRS registry administrators.

### Not in scope

- Runtime code, changes to bundled templates, changes to the design document,
  workflow ownership outside this decision, and deployment.
- Installing or executing MCP package code, running arbitrary scripts, or
  adding a scheduler, job store, credential path, or workflow engine.
- A live MCP integration test, credentials, host configuration, or a claim
  that F-31 is implemented; **F-31 is not implemented by this ADR**.

## Later implementation task: F-31-I1

**F-31-I1 — Implement the pinned MCP template converter and native adapter**
is the follow-on implementation task, not work completed by this ADR. Its
bounded scope is:

1. Implement strict manifest parsing, closed-schema validation, archive and
   digest verification, trusted-key verification, and structured fail-closed
   diagnostics in the R4/UMRS contract boundary.
2. Implement the pure deterministic converter and golden tests for the R4 and
   UMRS native shapes, including reordered JSON keys, all reference types,
   cycles, missing pins, unsupported declarations, and malicious archive
   paths. Tests must prove that no package module or subprocess is imported
   or executed.
3. Add the platform-owned `MCPStep` adapter to the existing UMRS pipeline SDK,
   with typed argument/output resolution, native `StepResult`/`output_keys`,
   existing broker authorization, and `mcp-trusted` placement. Add no new
   scheduler or job store.
4. Integrate registration with the existing immutable workflow catalog and
   native plan/commit/authorization path, recording all source pins and the
   native digest. Add offline unit/contract tests first; any live MCP or
   sandbox test is a separate, explicitly authorized deployment leg.

F-31 remains an open implementation gap until those changes, their tests,
and the required runtime evidence land. This ADR is the accepted design
contract for that later task.

## Rollout-status (2026-12-23)

- **Accepted:** D-1 through D-5 define the manifest, pins, trust/sandbox
  requirements, deterministic conversion, and execution separation.
- **Verified premises:** bundled templates are WorkflowDefinition-shaped
  dictionaries (`r4/src/r4/agent/templates/__init__.py:8-14`); the design
  question remains open (`docs/R4-UMRS-DESIGN.md:353`); ADR-134 and ADR-135
  are occupied and this record uses ADR-136.
- **Not landed:** no runtime contribution mechanism, `MCPStep` implementation,
  registry endpoint, package execution, or deployment is included. F-31-I1 is
  the named implementation follow-on.
- **Decision-task check:**
  `test -f docs/adr/136-mcp-contributed-workflow-templates.md && grep -q 'Conversion semantics' docs/adr/136-mcp-contributed-workflow-templates.md`.

## Related

- [ADR-021](021-workflow-model-unification.md) — canonical native workflow model and explicit DAG validation.
- [ADR-061](061-mini-rivault-sandbox-profiles.md) — named sandbox profiles, including `mcp-trusted`.
- [ADR-074](074-uploaded-step-code-runs-sandboxed.md) — uploaded code never enters the UMRS trust domain.
- [ADR-098](098-session-and-mcp-hosts.md) — MCP host placement and fail-closed `MCP_SERVER` execution.
- [ADR-105](105-umrs-agent-capability-layer.md) — typed workflow parameters and plan/commit authorization.
- [ADR-113](113-workflow-versions.md) — immutable workflow versions and source digests.
- [ADR-128](128-umrs-client-and-r4-separation.md) — R4/UMRS ownership and one execution authority.
- [R4 + UMRS design](../R4-UMRS-DESIGN.md) — the open F-31 workflow ownership question.
