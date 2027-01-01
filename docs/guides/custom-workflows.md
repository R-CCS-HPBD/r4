# Custom Workflow Guide

> **Rewritten 2026-12-25** against UMRS `devel`. The older text described a
> `Dockerfile` that the server built on upload, images pulled from a registry
> and an `auto_trigger` field. None of these work:
> [ADR-074](../adr/074-uploaded-step-code-runs-sandboxed.md) D-7 removed the
> first two, and nothing acts on the third.

This guide explains how to write a workflow, which container image its steps
run in, and how to get an image with your own packages. The commands for
running and following workflows are in
[chapter 9](../user-manual/09-workflows-jobs.md) of the user manual.

## Overview

A **workflow** is a directory with a `workflow.json` and the Python code of its
**steps**. You upload it with `r4 workflow upload`. Each step runs as a job in a
container on the site's compute nodes.

| Concept | Description |
|---|---|
| **Step** | A Python class with a `run()` method, named by its `entrypoint` (`my_step:MyStep`). |
| **Step image** | The container a step runs in: Python and libraries, not your code or data. |
| **Staged inputs** | The files a step may read. UMRS copies them in before the step starts and collects its outputs afterwards. |
| **`routing_hints`** | Per-step settings: the image and the GPU. |

A step has **no network and no credentials**. It cannot install packages,
download a model or call a service on its own while it runs.

## Create a workflow

### 1. Write the step

`my_step.py`:

```python
from umrs.pipeline_sdk import Step, StepContext, StepResult

PREFIX = "inputs/"  # must match stage_inputs in workflow.json


class MyStep(Step):
    name = "my_step"

    def setup(self, config: dict) -> None:
        self.suffix = config.get("suffix", ".txt")

    def run(self, ctx: StepContext) -> StepResult:
        listing = ctx.s3.list_objects_v2(Bucket=ctx.input_bucket, Prefix=PREFIX)
        written = []
        for item in listing.get("Contents", []):
            key = item["Key"]
            if not key.endswith(self.suffix):
                continue
            out = "upper/" + key[len(PREFIX):]
            ctx.upload_bytes(out, ctx.download_bytes(key).upper())
            written.append(out)
        return StepResult(output_keys=written)
```

A later step gets these keys as `ctx.input_keys` and reads them with
`ctx.download_parent_bytes(key)`.

### 2. Write `workflow.json`

```json
{
  "name": "my-workflow",
  "version": "1.0.0",
  "description": "Upper-cases every .txt file under inputs/ of the run bucket.",
  "source": {"type": "uploaded", "path": "."},
  "execution_mode": "slurm",
  "parameter_schema": {
    "type": "object",
    "properties": {
      "bucket": {"type": "string", "description": "A bucket you own."}
    },
    "required": ["bucket"]
  },
  "steps": [
    {
      "name": "my_step",
      "entrypoint": "my_step:MyStep",
      "depends_on": [],
      "config": {"suffix": ".txt"},
      "stage_inputs": {"prefixes": ["inputs/"]}
    }
  ]
}
```

`description` and a `depends_on` list on every step are required.

### 3. Check, upload and run

```bash
r4 workflow lint ./my-workflow
r4 workflow upload ./my-workflow
r4 workflow trigger my-workflow --param bucket=my-bucket --wait
r4 workflow results <execution id> --download ./results
```

## Choose a step image

| Your step needs | Use |
|---|---|
| numpy, pandas, OpenCV (CPU), Pillow, PyYAML, jsonschema, ffmpeg | the **platform step image**: the default, nothing to do |
| Other Python packages of small or medium size | [the packages in the workflow folder](#add-python-packages-to-the-workflow-folder): no operator needed |
| PyTorch, CUDA, system programs | a **custom image** that an operator has allowed on the site |
| Large or changing model weights | keep them in a bucket and list them in `stage_inputs`, not in the image |

Name a custom image in the step. Without `image`, the step runs in the platform
step image.

```json
{
  "name": "detect",
  "entrypoint": "detect:Detect",
  "depends_on": [],
  "routing_hints": {
    "image": "localhost/umrs-step-torch:<tag>",
    "gpu": true
  }
}
```

Ask the site's operator which images are allowed. Any other name is refused when
the step is about to run, and the message says so.

## Add Python packages to the workflow folder

The whole folder that `source.path` names is on Python's path when a step runs.
Run this in the workflow folder (the command reads `source.path` from
`workflow.json`):

```bash
cd my-workflow
r4 workflow vendor . biopython networkx
r4 workflow upload .
```

The command uses pip when the current Python has it, otherwise `uv`. It installs
into a temporary directory first and moves files into the source directory only
after the whole install succeeds. It never installs into your own Python
environment and never builds or runs package code: only wheels are accepted.

- The default target is an aarch64 Python 3.11 node. Use `--arch x86_64` for an
  Intel or AMD node. Dependencies are resolved and installed too, except packages
  already in the platform step image. A requested version that conflicts with the
  image's version is refused by name.
- The packages go directly into the source folder. A subfolder is not on the path.
- **Limits:** the command reports 500 MB zipped, 1 GiB and 20,000 files unpacked,
  and 200 MiB for a run under your own HPC account.
- **Not for** PyTorch, CUDA and other GPU packages, packages without a ready-made
  wheel for the node, and programs that need `apt`. Those need a custom image.
  The two can be combined: an allowed image with PyTorch, and small packages in
  the folder.

The command writes `vendored.json` with package versions, file paths and content
hashes. Running it again keeps earlier packages and replaces only files owned by
a package being reinstalled. Remove a package's unchanged, unshared files with:

```bash
r4 workflow vendor . --remove biopython
```

User files are never overwritten. Removal keeps edited files, files shared with
another recorded package, and anything not recorded in `vendored.json`.

*Checked 2026-12-25 with the platform's step worker, its base image and its
container restrictions on an ARM machine, not yet on a site.*

## Get a custom image onto a site

Today this needs the site's operator. Users will be able to do it themselves
once [ADR-110](../adr/110-self-service-step-images.md) is built; see its
rollout status for progress.

1. **Build** the image on top of the platform step image, for the processor of
   the site's nodes (`aarch64` on most of ours). Add files with `COPY` only:

   ```dockerfile
   FROM localhost/umrs-step:<platform tag>
   COPY site-packages/ /usr/local/lib/python3.11/site-packages/
   ```

   Prepare `site-packages/` beforehand with wheels for that processor. Keep the
   platform's labels, its step worker and its Python version, and put no
   credentials in the image. The operator gives you the platform image.
2. **Save** it: `podman save --format docker-archive -o my-image.tar <name:tag>`.
3. **Hand it to the operator**, who copies the archive into the site's image
   directory, adds the name to `step_executor.allowed_images` and deploys that
   setting. For runs under a person's own HPC account the operator also records
   the archive's SHA-256 and the image id.
4. **Use** the name in `routing_hints.image`. A changed image gets a new tag and
   goes through the same steps.

**Who can use it.** An allowed image can be named by every workflow on that
site. A run under your own HPC account also needs your login to be able to read
the image directory ([chapter 31](../user-manual/31-own-hpc-accounts.md)).

## Use a GPU

Set `"gpu": true` in `routing_hints` (and `"gpu_count": 2` for more than one),
and name an image that has CUDA libraries: the platform step image has none. Let
the step fail clearly when the GPU is missing:

```python
import torch

if not torch.cuda.is_available():
    raise RuntimeError("this step needs a GPU")
```

## Start a workflow when data arrives

Declare `triggers` at the top level of `workflow.json`:

```json
"triggers": [
  {"on": "ingest", "bucket": "uploads", "prefix": "images/", "project": "proj-a"}
]
```

See [Event triggers](../user-manual/09-workflows-jobs.md#event-triggers-upload--workflow).

## Workflow JSON Reference

| Field | Type | Description |
|-------|------|-------------|
| `name` | string | Unique workflow name |
| `version` | string | Required SemVer `MAJOR.MINOR.PATCH` (e.g. "1.2.0"); each registered version is kept and can be chosen with `name@version` ([ADR-113](../adr/113-workflow-versions.md), dated 2026-11-08; not landed yet: until then the server keeps one copy per name and runs the first-registered version) |
| `description` | string | Human-readable description |
| `source.type` | string | `uploaded` |
| `source.path` | string | Path to step code (usually ".") |
| `requirements` | array | A note of the packages the code needs. **Nothing installs them**: they must be in the step image or in the workflow folder |
| `triggers` | array | Start a run when data arrives (see above) |
| `parameter_schema` | object | JSON Schema of the run parameters |
| `execution_mode` | string | `slurm` for uploaded step code |
| `steps` | array | List of step definitions |
| `output.return_type` | string | "file" or "embedding" |
| `output.embedding_vector_size` | number | Vector size for embeddings |

### Step Definition

| Field | Type | Description |
|-------|------|-------------|
| `name` | string | Unique step name |
| `entrypoint` | string | Module:Class (e.g., "my_step:MyStep") |
| `config` | object | Step-specific configuration |
| `stage_inputs` | object | Files the step may read: `prefixes` in the run bucket, `params` that name a key |
| `routing_hints.image` | string | An allowed step image; default: the platform step image |
| `routing_hints.gpu` | boolean | Whether the step needs a GPU |
| `routing_hints.gpu_count` | number | GPUs for one job of the step (default 1) |
| `depends_on` | array | Required. Steps that must complete first; `[]` for a first step |

## Troubleshooting

| Message or symptom | What to do |
|---|---|
| `routing_hints.image … is not an allowed step image on this site` | Remove `image`, or name an image the operator has allowed |
| `Dockerfile ignored` on upload | Expected: the server never builds images. See "Get a custom image onto a site" |
| `No module named 'my_step'` | `source.path` must be the directory with the step code, usually `.` |
| `No module named` a library | The package is not in the step image, and `requirements` does not install it: [add it to the folder](#add-python-packages-to-the-workflow-folder) |
| `StagedS3Error` for a key | The step read a file outside its `stage_inputs`; declare the prefix |
| `no_image_digests`, `image_absent` or `image_label` | A run under your own HPC account: the operator has to record or stage the image ([chapter 31](../user-manual/31-own-hpc-accounts.md)) |
| `cuda` is not available | Set `routing_hints.gpu` and use an image with CUDA libraries |

A complete example with four steps is the system demo
[`demo-pipeline`](https://github.com/UMRS-org/umrs/tree/devel/demos/system/demo-pipeline).
