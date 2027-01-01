"""r4 recipe CLI — run/list/show/validate local recipes.

Usage:
    r4 recipe list [--path DIR ...] [--json]
    r4 recipe show <recipe> [--path DIR ...] [--json]
    r4 recipe run <recipe> [--path DIR ...] [--params-file PATH]
                            [--param key=value ...] [--preview] [--json]
    r4 recipe validate <recipe> [--path DIR ...] [--json]
    r4 recipe validate --all [--path DIR ...] [--json]
"""

from __future__ import annotations

import json
import logging
import math
import re
import sys
from argparse import ArgumentParser, Namespace
from pathlib import Path
from typing import Any

from packaging.version import InvalidVersion, Version

from r4._cli.base import CommandHandler
from r4._cli.registry import command
from r4.errors import R4Error
from r4.recipes import RecipeDefinition, builtin_recipe_dir, discover_recipes

logger = logging.getLogger(__name__)


class AmbiguousRecipeNameError(ValueError):
    """Raised when a bare recipe title identifies more than one source file."""


@command
class RecipeCommand(CommandHandler):
    name = "recipe"
    help = "Manage and run recipes"

    def register(self, subparsers: Any) -> ArgumentParser:
        parser = subparsers.add_parser(self.name, help=self.help)
        sub = parser.add_subparsers(dest="recipe_action")

        # run
        run_p = sub.add_parser("run", help="Run a recipe file")
        run_p.add_argument("file", help="Recipe file path or discovered recipe name")
        run_p.add_argument(
            "--path",
            action="append",
            type=Path,
            default=None,
            help=(
                "Directory to search recursively (repeatable; default: current directory "
                "and built-in recipes)"
            ),
        )
        run_p.add_argument(
            "--param",
            "-p",
            action="append",
            default=[],
            help="Parameter in key=value format",
        )
        run_p.add_argument(
            "--params-file",
            metavar="PATH",
            help="JSON object of recipe parameter values (strings, finite numbers, booleans)",
        )
        run_p.add_argument(
            "--force",
            action="store_true",
            help="Run despite security warnings",
        )
        run_p.add_argument(
            "--preview",
            action="store_true",
            help="Resolve and print the prompt without starting a model session",
        )
        run_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")

        # validate
        val_p = sub.add_parser("validate", help="Validate a recipe file or all discovered recipes")
        val_target = val_p.add_mutually_exclusive_group(required=True)
        val_target.add_argument(
            "file", nargs="?", help="Recipe file path or discovered recipe name"
        )
        val_target.add_argument(
            "--all",
            dest="all",
            action="store_true",
            help="Validate every discovered recipe without executing any recipe",
        )
        val_p.add_argument(
            "--path",
            action="append",
            type=Path,
            default=None,
            help=(
                "Directory to search recursively (repeatable; default: current directory "
                "and built-in recipes)"
            ),
        )
        val_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")

        # show
        show_p = sub.add_parser("show", help="Show one local recipe without running it")
        show_p.add_argument("file", help="Recipe file path or discovered recipe name")
        show_p.add_argument(
            "--path",
            action="append",
            type=Path,
            default=None,
            help=(
                "Directory to search recursively (repeatable; default: current directory "
                "and built-in recipes)"
            ),
        )
        show_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")

        # list
        list_p = sub.add_parser("list", help="List local recipes")
        list_p.add_argument("--json", dest="as_json", action="store_true", help="JSON output")
        list_p.add_argument(
            "--path",
            action="append",
            type=Path,
            default=None,
            help=(
                "Directory to search recursively (repeatable; default: current directory "
                "and built-in recipes)"
            ),
        )

        return parser

    def handle(self, args: Namespace) -> int:
        action = getattr(args, "recipe_action", None)
        if action == "validate":
            return self._validate(args)
        if action == "show":
            return self._show(args)
        if action == "run":
            return self._run(args)
        if action == "list":
            return self._list(args)
        print("Usage: r4 recipe {run|validate|show|list}", file=sys.stderr)
        return 1

    def _validate(self, args: Namespace) -> int:
        """Validate a local recipe without executing it."""
        from r4.recipes import load_recipe, scan_recipe

        if getattr(args, "all", False):
            return _validate_all_recipes(args)

        as_json = getattr(args, "as_json", False)
        try:
            path = _resolve_recipe_path(args)
        except AmbiguousRecipeNameError as exc:
            return _print_validation_error(Path(args.file), str(exc), as_json)
        if not path.exists():
            if as_json:
                print(json.dumps({"valid": False, "file": str(path), "error": "File not found"}))
                return 1
            print(f"File not found: {path}", file=sys.stderr)
            return 1

        try:
            recipe = load_recipe(path)
        except Exception as exc:
            if as_json:
                print(json.dumps({"valid": False, "file": str(path), "error": str(exc)}))
                return 1
            print(f"Error: {exc}", file=sys.stderr)
            return 1

        version_error = _r4_version_error(recipe.min_r4_version)
        if version_error is not None:
            return _print_validation_error(path, version_error, as_json)

        warnings = scan_recipe(recipe)
        return _validate_recipe_findings(recipe, path, warnings, as_json)

    def _run(self, args: Namespace) -> int:
        """Run a recipe locally, rejecting unsupported execution."""
        try:
            path = _resolve_recipe_path(args)
        except AmbiguousRecipeNameError as exc:
            _print_recipe_run_error(args, str(exc))
            return 1
        if not path.exists():
            message = f"File not found: {path}"
            if getattr(args, "as_json", False):
                _print_recipe_run_error(args, message)
            else:
                print(message, file=sys.stderr)
            return 1

        try:
            params = _load_recipe_params_file(getattr(args, "params_file", None))
        except ValueError as exc:
            _print_recipe_params_file_error(args, exc)
            return 1

        try:
            params.update(_parse_recipe_params(args.param))
        except ValueError as exc:
            _print_recipe_run_error(args, str(exc))
            return 1

        # Try local recipe module first (portable, user-shareable YAML)
        result = _try_run_local_recipe(path, params, getattr(args, "force", False), args)
        if result >= 0:
            return result

        _print_recipe_run_error(
            args,
            f"unsupported recipe execution for {path}: "
            "no executable local implementation is available, and remote UMRS "
            "execution is not implemented; no local or remote implementation ran "
            "and nothing was submitted.",
        )
        return 1

    def _show(self, args: Namespace) -> int:
        """Display one complete local recipe without executing it."""
        from r4.recipes import load_recipe

        try:
            file_path = _resolve_recipe_path(args)
            recipe = load_recipe(file_path)
        except (FileNotFoundError, ValueError) as exc:
            if getattr(args, "as_json", False):
                print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
            else:
                print(f"Error: {exc}", file=sys.stderr)
            return 1

        if getattr(args, "as_json", False):
            print(json.dumps(_recipe_record(recipe), indent=2))
        else:
            _print_recipe_text(recipe)
        return 0

    def _list(self, args: Namespace) -> int:
        """List portable recipes found on the local filesystem."""
        from r4.recipes import discover_recipes

        search_paths = _default_recipe_search_paths(getattr(args, "path", None))
        recipes = discover_recipes(search_paths)
        records = [
            {
                "title": name,
                "version": recipe.version,
                "description": recipe.description,
                "source_path": str(recipe.source_path or ""),
                "parameters": _parameter_records(recipe.parameters),
            }
            for name, recipe in sorted(
                recipes.items(),
                key=lambda item: (item[1].title, str(item[1].source_path or "")),
            )
        ]

        if getattr(args, "as_json", False):
            print(json.dumps(records, indent=2))
            return 0
        if not records:
            print("No local recipes found.")
            return 0
        print("Local recipes:")
        for record in records:
            print(f"  {record['title']} (v{record['version']})")
            print(f"    {record['source_path']}")
            if record["description"]:
                print(f"    {record['description']}")
        return 0


def _parameter_records(parameters: list[Any]) -> list[dict[str, Any]]:
    """Return the public JSON metadata for recipe parameters."""
    return [
        {
            "key": parameter.key,
            "input_type": parameter.input_type,
            "requirement": parameter.requirement,
            "default": parameter.default,
            "description": parameter.description,
        }
        for parameter in parameters
    ]


def _default_recipe_search_paths(explicit_paths: list[Path] | None) -> list[Path]:
    """Add packaged recipes only when the caller did not choose search roots."""
    if explicit_paths:
        return [Path(path) for path in explicit_paths]
    cwd = Path.cwd()
    builtin = builtin_recipe_dir()
    if builtin.resolve().is_relative_to(cwd.resolve()):
        return [cwd]
    return [cwd, builtin]


def _resolve_recipe_path(args: Namespace) -> Path:
    """Keep existing paths authoritative, otherwise resolve a discovered name."""
    path = Path(args.file)
    if path.is_file():
        return path

    search_paths = _default_recipe_search_paths(getattr(args, "path", None))
    discovered = discover_recipes(search_paths)
    selected = _select_named_recipe(discovered, str(args.file))
    if selected is None or selected.source_path is None:
        return path
    return selected.source_path


def _select_named_recipe(
    discovered: dict[str, RecipeDefinition], title: str
) -> RecipeDefinition | None:
    """Select one title match, refusing multiple source files."""
    selected = discovered.get(title)
    if selected is not None and selected.title != title:
        # A suffixed discovery key explicitly addresses one duplicate.
        return selected
    candidates = _recipes_with_title(discovered, title)
    if len(candidates) <= 1:
        return candidates[0] if candidates else None
    sources = ", ".join(str(candidate.source_path) for candidate in candidates)
    raise AmbiguousRecipeNameError(
        f"Ambiguous recipe name '{title}': matching source paths: {sources}. "
        "Use an explicit recipe path."
    )


def _recipes_with_title(
    discovered: dict[str, RecipeDefinition], title: str
) -> list[RecipeDefinition]:
    """Return title matches once per physical source file."""
    candidates: dict[Path | int, RecipeDefinition] = {}
    for recipe in discovered.values():
        if recipe.title != title:
            continue
        source = recipe.source_path
        key = source.resolve() if source is not None else id(recipe)
        candidates.setdefault(key, recipe)
    return list(candidates.values())


def _recipe_record(recipe: RecipeDefinition) -> dict[str, Any]:
    """Return the complete JSON representation of one recipe definition."""
    return {
        "version": recipe.version,
        "title": recipe.title,
        "description": recipe.description,
        "instructions": recipe.instructions,
        "model": recipe.model,
        "parameters": _parameter_records(recipe.parameters),
        "tools": list(recipe.tools),
        "prompt": recipe.prompt,
        "min_r4_version": recipe.min_r4_version,
        "max_iterations": recipe.max_iterations,
        "yolo_mode": recipe.yolo_mode,
        "source_path": str(recipe.source_path or ""),
    }


def _print_recipe_parameters(recipe: RecipeDefinition) -> None:
    """Print typed parameter metadata without resolving any values."""
    print("Parameters:")
    if not recipe.parameters:
        print("  (none)")
        return
    for parameter in recipe.parameters:
        print(f"  - {parameter.key}")
        print(f"    Type: {parameter.input_type}")
        print(f"    Requirement: {parameter.requirement}")
        print(f"    Default: {json.dumps(parameter.default)}")
        print(f"    Description: {parameter.description}")


def _print_recipe_section(title: str, contents: str) -> None:
    """Print a complete free-form recipe section."""
    print(f"{title}:")
    print(contents or "(none)")


def _print_recipe_text(recipe: RecipeDefinition) -> None:
    """Print all recipe metadata and its full instructions and prompt."""
    print(f"Title: {recipe.title}")
    print(f"Version: {recipe.version}")
    print(f"Description: {recipe.description or '(none)'}")
    print(f"Source path: {recipe.source_path or '(unknown)'}")
    print(f"Model: {recipe.model}")
    print(f"Minimum R4 version: {recipe.min_r4_version or '(none)'}")
    print(f"Max iterations: {recipe.max_iterations}")
    print(f"YOLO mode: {str(recipe.yolo_mode).lower()}")
    print("Tools:")
    if recipe.tools:
        for tool in recipe.tools:
            print(f"  - {tool}")
    else:
        print("  (none declared)")
    _print_recipe_parameters(recipe)
    _print_recipe_section("Instructions", recipe.instructions)
    _print_recipe_section("Prompt", recipe.prompt)


def _parse_recipe_params(params_arg: list[str]) -> dict[str, str]:
    """Parse ``--param key=value`` arguments into a dict."""
    result: dict[str, str] = {}
    for p in params_arg:
        if "=" not in p:
            raise ValueError(f"Invalid --param {p!r}: expected KEY=VALUE with a non-empty key")
        k, v = p.split("=", 1)
        if not k:
            raise ValueError(f"Invalid --param {p!r}: expected KEY=VALUE with a non-empty key")
        result[k] = v
    return result


def _load_recipe_params_file(path: str | None) -> dict[str, Any]:
    """Load a flat JSON object of scalar recipe parameter values."""
    if path is None:
        return {}

    file_path = Path(path).expanduser()
    try:
        contents = file_path.read_text(encoding="utf-8")
    except FileNotFoundError:
        raise ValueError(f"Parameters file not found: {file_path}") from None
    except (OSError, UnicodeError) as exc:
        raise ValueError(f"Could not read parameters file {file_path}: {exc}") from None

    try:
        values = json.loads(contents)
    except json.JSONDecodeError as exc:
        raise ValueError(
            f"Invalid JSON in parameters file {file_path}: {exc.msg} "
            f"(line {exc.lineno}, column {exc.colno})"
        ) from None

    if not isinstance(values, dict):
        raise ValueError(f"Parameters file must contain one JSON object: {file_path}")
    for key, value in values.items():
        _validate_recipe_params_file_value(file_path, key, value)
    return values


def _validate_recipe_params_file_value(path: Path, key: str, value: Any) -> None:
    """Reject values outside the scalar types accepted by a params file."""
    if isinstance(value, (str, int, bool)):
        return
    if isinstance(value, float) and math.isfinite(value):
        return
    raise ValueError(
        f"Invalid value for parameter {key!r} in {path}: "
        "expected a string, finite number, or boolean"
    )


def _print_recipe_run_error(args: Namespace | None, message: str) -> None:
    """Report a recipe setup error in the requested output format."""
    if getattr(args, "as_json", False):
        print(json.dumps({"ok": False, "error": message}, indent=2))
    else:
        print(f"Error: {message}", file=sys.stderr)


def _print_recipe_params_file_error(args: Namespace, exc: ValueError) -> None:
    """Report parameter-file input errors using the recipe run conventions."""
    if getattr(args, "as_json", False):
        print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
    else:
        print(f"Error: {exc}", file=sys.stderr)


def _coerce_recipe_params(recipe: Any, params: dict[str, Any]) -> dict[str, Any]:
    """Convert CLI strings to the types declared by the recipe parameters."""
    coerced: dict[str, Any] = dict(params)
    for parameter in recipe.parameters:
        if parameter.key not in params:
            continue
        value = params[parameter.key]
        if not isinstance(value, str):
            continue
        try:
            if parameter.input_type == "integer":
                coerced[parameter.key] = int(value)
            elif parameter.input_type == "float":
                coerced[parameter.key] = float(value)
            elif parameter.input_type == "boolean":
                coerced[parameter.key] = {"true": True, "false": False}[value.strip().lower()]
        except (KeyError, ValueError):
            # Leave invalid values as strings for the existing validation error path.
            pass
    return coerced


_PROMPT_PLACEHOLDER_RE = re.compile(r"\{\{\s*([^{}]+?)\s*\}\}")


def _prompt_placeholder_keys(prompt: str) -> list[str]:
    """Return unique, trimmed keys from template-style prompt placeholders."""
    keys: list[str] = []
    for match in _PROMPT_PLACEHOLDER_RE.finditer(prompt):
        key = match.group(1).strip()
        if key and key not in keys:
            keys.append(key)
    return keys


def _undeclared_placeholder_error(recipe: RecipeDefinition) -> str | None:
    """Return an error for placeholders without a declared parameter."""
    declared_keys = {parameter.key for parameter in recipe.parameters}
    for field in ("prompt", "instructions"):
        undeclared_keys = [
            key
            for key in _prompt_placeholder_keys(getattr(recipe, field) or "")
            if key not in declared_keys
        ]
        if undeclared_keys:
            return f"undeclared recipe {field} placeholder(s): {', '.join(undeclared_keys)}"
    return None


def _unresolved_prompt_keys(
    recipe: Any,
    resolved_prompt: str,
    param_values: dict[str, Any] | None = None,
    template: str | None = None,
) -> list[str]:
    """Find placeholders left in a prompt or filled from a missing default."""
    keys = _prompt_placeholder_keys(resolved_prompt)
    if param_values is None:
        return keys

    parameters = {parameter.key: parameter for parameter in recipe.parameters}
    source = recipe.prompt if template is None else template
    for key in _prompt_placeholder_keys(source):
        parameter = parameters.get(key)
        if (
            key not in keys
            and key not in param_values
            and parameter is not None
            and parameter.default is None
        ):
            keys.append(key)
    return keys


def _resolve_recipe_instructions(recipe: RecipeDefinition, params: dict[str, Any]) -> str:
    """Apply the same declared-parameter substitution used for recipe prompts."""
    param_values = {
        param.key: str(params.get(param.key, "" if param.default is None else param.default))
        for param in recipe.parameters
    }
    return _PROMPT_PLACEHOLDER_RE.sub(
        lambda match: param_values.get(match.group(1).strip(), match.group(0)), recipe.instructions
    )


def _recipe_placeholder_error(
    recipe: RecipeDefinition, resolved_prompt: str, typed_params: dict[str, Any]
) -> str | None:
    """Resolve instructions and reject placeholders in either recipe text."""
    unresolved_keys = _unresolved_prompt_keys(recipe, resolved_prompt, typed_params)
    if unresolved_keys:
        return f"unresolved recipe prompt placeholder(s): {', '.join(unresolved_keys)}"

    instruction_template = recipe.instructions
    recipe.instructions = _resolve_recipe_instructions(recipe, typed_params)
    unresolved_instruction_keys = _unresolved_prompt_keys(
        recipe,
        recipe.instructions,
        typed_params,
        template=instruction_template,
    )
    resolved_instruction_keys = set(_prompt_placeholder_keys(recipe.instructions))
    omitted_optional = {
        parameter.key
        for parameter in recipe.parameters
        if parameter.default is None and parameter.requirement == "optional"
    } - typed_params.keys()
    unresolved_instruction_keys = [
        key
        for key in unresolved_instruction_keys
        if key not in omitted_optional or key in resolved_instruction_keys
    ]
    if unresolved_instruction_keys:
        return (
            "unresolved recipe instructions placeholder(s): "
            f"{', '.join(unresolved_instruction_keys)}"
        )
    return None


def _load_recipe_for_run(path: Path, args: Namespace | None = None) -> tuple[Any | None, int]:
    """Load a recipe, preserving parser diagnostics."""
    try:
        from r4.recipes import load_recipe  # noqa: F811
    except ImportError:
        return None, -1

    try:
        return load_recipe(path), 0
    except FileNotFoundError:
        return None, -1
    except (OSError, ValueError) as exc:
        _print_recipe_run_error(args, str(exc))
        return None, 1


def _print_validation_success(recipe: RecipeDefinition, path: Path, as_json: bool) -> int:
    """Print the successful validation result in the requested format."""
    if as_json:
        print(json.dumps({"valid": True, "file": str(path)}))
        return 0
    print(f"Recipe '{recipe.title}' v{recipe.version} is valid.")
    print(f"  Prompt: {len(recipe.prompt)} chars")
    print(f"  Params: {len(recipe.parameters)}")
    return 0


def _validate_recipe_findings(
    recipe: RecipeDefinition, path: Path, warnings: list[str], as_json: bool
) -> int:
    """Validate recipe findings and print the appropriate result."""
    if warnings:
        if as_json:
            error = f"{len(warnings)} security warning(s): " + "; ".join(warnings)
            print(
                json.dumps(
                    {"valid": False, "file": str(path), "error": error, "warnings": warnings}
                )
            )
            return 1
        print(f"⚠  {len(warnings)} security warning(s):")
        for warning in warnings:
            print(f"   - {warning}")
        return 1
    placeholder_error = _undeclared_placeholder_error(recipe)
    if placeholder_error:
        if as_json:
            print(
                json.dumps(
                    {
                        "valid": False,
                        "file": str(path),
                        "error": placeholder_error,
                        "warnings": warnings,
                    }
                )
            )
            return 1
        return _print_validation_error(path, placeholder_error, as_json)
    return _print_validation_success(recipe, path, as_json)


def _recipe_validation_paths(
    search_paths: list[Path], discovered: dict[str, RecipeDefinition]
) -> list[Path]:
    """Include malformed recipe files that discovery cannot construct."""
    paths: list[Path] = []
    seen: set[Path] = set()
    for search_path in search_paths:
        if not search_path.exists():
            continue
        for path in search_path.rglob("*.recipe.yaml"):
            if path not in seen:
                paths.append(path)
                seen.add(path)
    for recipe in discovered.values():
        if recipe.source_path is not None:
            path = Path(recipe.source_path)
            if path not in seen:
                paths.append(path)
                seen.add(path)
    return sorted(paths, key=lambda path: str(path))


def _validate_discovered_recipe(path: Path) -> dict[str, Any]:
    """Return all local validation findings for one recipe path."""
    from r4.recipes import load_recipe, scan_recipe

    result: dict[str, Any] = {
        "path": str(path),
        "valid": False,
        "errors": [],
        "warnings": [],
    }
    try:
        recipe = load_recipe(path)
        warnings = scan_recipe(recipe)
    except Exception as exc:
        result["errors"].append(str(exc))
        return result

    result["warnings"] = list(warnings)
    version_error = _r4_version_error(recipe.min_r4_version)
    if version_error is not None:
        result["errors"].append(version_error)
    placeholder_error = _undeclared_placeholder_error(recipe)
    if placeholder_error is not None:
        result["errors"].append(placeholder_error)
    if warnings:
        result["errors"].append(f"{len(warnings)} security warning(s): " + "; ".join(warnings))
    result["valid"] = not result["errors"]
    return result


def _print_all_validation_results(results: list[dict[str, Any]]) -> None:
    """Print a human-readable aggregate validation report."""
    if not results:
        print("No recipes found.")
        return
    for result in results:
        status = "valid" if result["valid"] else "invalid"
        print(f"Recipe '{result['path']}' is {status}.")
        for error in result["errors"]:
            print(f"  Error: {error}")
        for warning in result["warnings"]:
            print(f"  Warning: {warning}")


def _validate_all_recipes(args: Namespace) -> int:
    """Validate every discovered recipe without constructing a runner."""
    search_paths = _default_recipe_search_paths(getattr(args, "path", None))
    discovered = discover_recipes(search_paths)
    paths = _recipe_validation_paths(search_paths, discovered)
    results = [_validate_discovered_recipe(path) for path in paths]
    valid = all(result["valid"] for result in results)
    if getattr(args, "as_json", False):
        print(json.dumps({"valid": valid, "results": results}))
    else:
        _print_all_validation_results(results)
    return 0 if valid else 1


def _print_validation_error(path: Path, error: str, as_json: bool) -> int:
    """Print a validation error in the requested format."""
    if as_json:
        print(json.dumps({"valid": False, "file": str(path), "error": error}))
        return 1
    print(f"Error: {error}", file=sys.stderr)
    return 1


def _r4_version_error(minimum: str | None) -> str | None:
    """Return a diagnostic when the running client cannot execute a recipe."""
    if minimum is None:
        return None

    from r4 import __version__

    try:
        minimum_version = Version(minimum)
    except InvalidVersion:
        return f"Invalid recipe min_r4_version {minimum!r}: expected a valid version"

    try:
        running_version = Version(__version__)
    except InvalidVersion:
        return f"Invalid running R4 version {__version__!r}: expected a valid version"

    if running_version < minimum_version:
        return f"Recipe requires R4 >= {minimum}, but the running client is R4 {__version__}"
    return None


def _try_run_local_recipe(
    path: Path, params: dict[str, Any], force: bool, args: Namespace | None = None
) -> int:
    """Try loading + running a local recipe. Returns -1 if not a recipe file."""
    recipe, load_status = _load_recipe_for_run_with_args(path, args)
    if load_status:
        return load_status
    if recipe is None:  # pragma: no cover - defensive
        return -1

    version_error = _r4_version_error(recipe.min_r4_version)
    if version_error is not None:
        _print_recipe_run_error(args, version_error)
        return 1

    if _fail_on_recipe_warnings_with_args(recipe, force, args):
        return 1

    typed_params = _coerce_recipe_params(recipe, params)
    validation_errors = recipe.validate_params(typed_params)
    if validation_errors:
        if getattr(args, "as_json", False):
            message = "Parameter errors: " + "; ".join(validation_errors)
            _print_recipe_run_error(args, message)
            return 1
        print("Parameter errors:")
        for e in validation_errors:
            print(f"  - {e}")
        return 1

    resolved_prompt = recipe.resolve_prompt(typed_params)
    placeholder_error = _recipe_placeholder_error(recipe, resolved_prompt, typed_params)
    if placeholder_error:
        _print_recipe_run_error(args, placeholder_error)
        return 1

    return _run_or_preview_local_recipe(recipe, resolved_prompt, args)


def _load_recipe_for_run_with_args(path: Path, args: Namespace | None) -> tuple[Any | None, int]:
    """Keep the legacy loader call shape for human-readable runs."""
    if getattr(args, "as_json", False):
        return _load_recipe_for_run(path, args)
    return _load_recipe_for_run(path)


def _fail_on_recipe_warnings_with_args(
    recipe: RecipeDefinition, force: bool, args: Namespace | None
) -> bool:
    """Keep the legacy warning-check call shape for human-readable runs."""
    if getattr(args, "as_json", False):
        return _fail_on_recipe_warnings(recipe, force, args)
    return _fail_on_recipe_warnings(recipe, force)


def _fail_on_recipe_warnings(recipe, force: bool, args: Namespace | None = None) -> bool:
    """Return True if scan found warnings and user didn't --force."""
    from r4.recipes import scan_recipe  # noqa: F811

    warnings = scan_recipe(recipe)
    if not warnings:
        return False
    if not force and getattr(args, "as_json", False):
        message = f"{len(warnings)} security warning(s): " + "; ".join(warnings)
        _print_recipe_run_error(args, message)
        return True
    warning_stream = sys.stderr if getattr(args, "as_json", False) else sys.stdout
    print(f"⚠  {len(warnings)} security warning(s):", file=warning_stream)
    for w in warnings:
        print(f"   - {w}", file=warning_stream)
    if not force:
        print("Use --force to run anyway.")
        return True
    return False


def _print_local_recipe_header(recipe: RecipeDefinition, args: Namespace | None) -> None:
    if getattr(args, "as_json", False):
        return
    print(f"Running local recipe: {recipe.title}")
    print(f"  Model: {recipe.model}")
    print(f"  Tools: {', '.join(recipe.tools) if recipe.tools else '(none)'}")


def _run_or_preview_local_recipe(
    recipe: RecipeDefinition, resolved_prompt: str, args: Namespace | None
) -> int:
    """Print the resolved prompt in preview mode, otherwise execute the recipe."""
    if getattr(args, "preview", False):
        _print_local_recipe_preview(recipe, resolved_prompt, args)
        return 0
    _print_local_recipe_header(recipe, args)
    return _run_local_recipe(recipe, resolved_prompt, args)


def _print_local_recipe_preview(
    recipe: RecipeDefinition, resolved_prompt: str, args: Namespace | None
) -> None:
    """Print a resolved recipe without creating an execution result banner."""
    max_iterations = getattr(recipe, "max_iterations", 20)
    yolo_mode = getattr(recipe, "yolo_mode", False)
    if getattr(args, "as_json", False):
        print(
            json.dumps(
                {
                    "status": "preview",
                    "title": recipe.title,
                    "model": recipe.model,
                    "max_iterations": max_iterations,
                    "yolo_mode": yolo_mode,
                    "instructions": recipe.instructions,
                    "tools": list(recipe.tools),
                    "prompt": resolved_prompt,
                }
            )
        )
        return
    print(f"Preview local recipe: {recipe.title}")
    print(f"  Model: {recipe.model}")
    print(f"  Max iterations: {max_iterations}")
    print(f"  YOLO mode: {str(yolo_mode).lower()}")
    print(f"  Instructions: {recipe.instructions}")
    print(f"  Tools: {', '.join(recipe.tools)}")
    print("Resolved prompt:")
    print(resolved_prompt)


def _print_local_recipe_start(args: Namespace | None) -> None:
    if getattr(args, "as_json", False):
        return
    print()
    print("─" * 50)


def _print_local_recipe_result(
    recipe: RecipeDefinition, result: str, args: Namespace | None
) -> None:
    if getattr(args, "as_json", False):
        print(
            json.dumps(
                {
                    "status": "completed",
                    "title": recipe.title,
                    "model": recipe.model,
                    "result": result,
                }
            )
        )
        return
    print("─" * 50)
    print(result)


def _print_local_recipe_error(args: Namespace | None, exc: R4Error) -> None:
    if getattr(args, "as_json", False):
        print(json.dumps({"ok": False, "error": str(exc)}, indent=2))
    else:
        print(f"Recipe execution failed: {exc}", file=sys.stderr)


def _recipe_tools_were_omitted(recipe: RecipeDefinition) -> bool:
    """Return whether an empty declaration means the recipe omitted tools."""
    return not recipe.tools and not getattr(recipe, "tools_declared", False)


def _select_recipe_tools(
    recipe: RecipeDefinition, all_tools: list[dict[str, Any]], args: Namespace | None
) -> list[dict[str, Any]] | None:
    """Select requested built-ins, rejecting names absent from this run's list."""
    if _recipe_tools_were_omitted(recipe):
        return all_tools
    known_tools = {tool["name"] for tool in all_tools}
    unknown_tools = [name for name in recipe.tools if name not in known_tools]
    if unknown_tools:
        message = "; ".join(f"Unknown tool: '{name}'" for name in unknown_tools)
        _print_recipe_run_error(args, message)
        return None
    allowed = set(recipe.tools)
    return [tool for tool in all_tools if tool["name"] in allowed]


def _approve_recipe_tool(tool_name: str, description: str, _arguments: dict[str, Any]) -> bool:
    """Ask the terminal user before a non-YOLO recipe tool call."""
    print(description, file=sys.stderr, flush=True)
    try:
        answer = input(f"Approve tool '{tool_name}'? [y/N] ")
    except EOFError:
        return False
    return answer.strip().lower() in {"y", "yes"}


def _recipe_permission_manager(recipe: RecipeDefinition) -> Any:
    """Build the declared local-run policy without weakening its tool fences."""
    from r4.companion.permissions import PermissionManager, PermissionMode

    if getattr(recipe, "yolo_mode", False):
        return PermissionManager(PermissionMode.TRUST)
    return PermissionManager(PermissionMode.ASK_ALWAYS, approval_callback=_approve_recipe_tool)


def _run_local_recipe(recipe, resolved_prompt: str, args: Namespace | None = None) -> int:
    """Execute a local recipe via the R4 companion agent.

    Its web tools follow the user's choice (ADR-099 D-2): ``r4 --web``, the
    question on a terminal, else the non-interactive order with its notice
    (RS-1 round-2 fix W2-2: they refused every call)."""
    unresolved_keys = _unresolved_prompt_keys(recipe, resolved_prompt)
    if unresolved_keys:
        print(
            f"Recipe execution failed: unresolved prompt placeholder(s): "
            f"{', '.join(unresolved_keys)}",
            file=sys.stderr,
        )
        return 1

    try:
        from r4._cli.web_access_prompt import cli_agent_web_getter
        from r4.client import Client
        from r4.companion import ResearchCompanion
        from r4.companion.tools import get_builtin_tools
        from r4.config import get_config

        config = get_config()
        if recipe.model and recipe.model != "rivault-gpt-oss-static":
            config.model = recipe.model

        # ADR-101: the agent's processes run in the sandbox r4 --sandbox sets,
        # settled before the web question (whose note reads it).
        from r4._cli.sandbox_prompt import cli_agent_sandbox_and_web

        web_access = cli_agent_sandbox_and_web(
            args, config, lambda: cli_agent_web_getter(args, config)
        )
        client = Client(config=config)
        all_tools = get_builtin_tools(web_access=web_access)
        active_tools = _select_recipe_tools(recipe, all_tools, args)
        if active_tools is None:
            return 1

        companion_kwargs: dict[str, Any] = {
            "max_tool_rounds": getattr(recipe, "max_iterations", 20),
            "permission_manager": _recipe_permission_manager(recipe),
        }
        if recipe.model:
            companion_kwargs["model"] = recipe.model
        companion = ResearchCompanion(client, **companion_kwargs)
        companion.needed_tools = frozenset(recipe.tools or ())  # chosen by name: all are sent
        _print_local_recipe_start(args)
        send_kwargs: dict[str, Any] = {"tools": active_tools}
        if recipe.instructions:
            send_kwargs["extra_system"] = recipe.instructions
        result = companion.send(resolved_prompt, **send_kwargs)
        _print_local_recipe_result(recipe, result, args)
        return 0

    except R4Error as exc:
        _print_local_recipe_error(args, exc)
        return 1
