"""Recipe system — shareable, parameterized agent workflows.

Inspired by goose's recipe YAML format. Recipes are portable, validated
YAML files that define agent workflows with parameters, instructions, tools,
and security constraints. Users can compose, share, fork, and run recipes.

Key differences from UMRS workflows:
- Recipes are r4-side, user-shareable, run on the user's machine
- UMRS workflows are server-side, durable, Slurm-orchestrated
- Recipes target quick, interactive agent sessions (NOT HPC jobs)

Recipe YAML format (v1.0.0):
```yaml
version: "1.0.0"
title: "Summarize Research Papers"
description: "Reads PDFs from a directory and produces summaries"
instructions: "You are a research assistant. Be concise and cite sources."
model: "rivault-gpt-oss-static"
parameters:
  - key: paper_dir
    input_type: string
    requirement: required
    description: "Directory containing PDF files"
  - key: max_papers
    input_type: integer
    requirement: optional
    default: 10
tools:
  - file_read
  - file_write
  - grep_search
  - shell_exec
prompt: |
  Read up to {{ max_papers }} PDF files from {{ paper_dir }}.
  For each paper, write a one-paragraph summary.
  Save all summaries to summaries.md.
```
"""

from __future__ import annotations

import logging
import math
import re
from dataclasses import dataclass, field
from importlib import resources
from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml

logger = logging.getLogger(__name__)


def builtin_recipe_dir() -> Path:
    """Return the package-relative directory containing the starter recipes."""
    return Path(str(resources.files(__package__).joinpath("builtin")))


# ---------------------------------------------------------------------------
# Data model
# ---------------------------------------------------------------------------


def _is_string(value: Any) -> bool:
    return isinstance(value, str)


def _is_integer(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _is_float(value: Any) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _is_boolean(value: Any) -> bool:
    return isinstance(value, bool)


_TYPE_PREDICATES = {
    "string": _is_string,
    "integer": _is_integer,
    "float": _is_float,
    "boolean": _is_boolean,
}


@dataclass
class RecipeParameter:
    """A single parameter in a recipe."""

    key: str
    input_type: str = "string"  # string, integer, float, boolean
    requirement: str = "optional"  # required, optional
    default: Any = None
    description: str = ""

    def validate_value(self, value: Any) -> List[str]:
        """Validate a value against this parameter's type. Returns list of errors."""
        predicate = _TYPE_PREDICATES.get(self.input_type)
        if (
            self.input_type in ("integer", "float")
            and isinstance(value, float)
            and not math.isfinite(value)
        ):
            return [f"Parameter '{self.key}' expected finite {self.input_type}, got {value}"]
        if predicate is not None and not predicate(value):
            return [
                f"Parameter '{self.key}' expected {self.input_type}, got {type(value).__name__}"
            ]
        return []


@dataclass
class RecipeDefinition:
    """A validated recipe definition."""

    version: str
    title: str
    description: str = ""
    instructions: str = ""
    model: str = "rivault-gpt-oss-static"
    parameters: List[RecipeParameter] = field(default_factory=list)
    tools: List[str] = field(default_factory=list)
    prompt: str = ""
    min_r4_version: Optional[str] = None
    max_iterations: int = 20
    yolo_mode: bool = False  # auto-approve all tools
    source_path: Optional[Path] = None  # where this was loaded from
    # Distinguish an omitted tools field from an explicit empty declaration.
    tools_declared: bool = False

    def resolve_prompt(self, param_values: Dict[str, Any]) -> str:
        """Substitute declared placeholders in one pass, keeping values literal."""
        values = {
            param.key: str(
                param_values.get(param.key, "" if param.default is None else param.default)
            )
            for param in self.parameters
        }
        placeholder = re.compile(r"\{\{\s*([^{}]+?)\s*\}\}")
        return placeholder.sub(
            lambda match: values.get(match.group(1).strip(), match.group(0)),
            self.prompt,
        )

    def validate_params(self, param_values: Dict[str, Any]) -> List[str]:
        """Validate provided parameter values against the recipe definition."""
        errors: List[str] = []

        for param in self.parameters:
            if param.key not in param_values:
                if param.requirement == "required" and param.default is None:
                    errors.append(f"Missing required parameter: '{param.key}'")
                continue
            errors.extend(param.validate_value(param_values[param.key]))

        declared_keys = {param.key for param in self.parameters}
        for key in sorted(set(param_values) - declared_keys):
            errors.append(f"Unknown parameter: '{key}'")

        return errors

    def validate_references(self) -> List[str]:
        """Validate that referenced tools exist. Returns list of warnings."""
        from r4.companion.tools import get_builtin_tools

        known = {tool["name"] for tool in get_builtin_tools(web_access=lambda: False)}
        return [f"Unknown tool: '{t}'" for t in self.tools if t not in known]


# ---------------------------------------------------------------------------
# Loading
# ---------------------------------------------------------------------------


def load_recipe(path: Path) -> RecipeDefinition:
    """Load and validate a recipe from a YAML file.

    Raises:
        FileNotFoundError: If *path* doesn't exist.
        ValueError: If the YAML is invalid or the recipe schema is wrong.
    """
    if not path.is_file():
        raise FileNotFoundError(f"Recipe file not found: {path}")

    with path.open(encoding="utf-8") as fh:
        try:
            raw = yaml.safe_load(fh)
        except yaml.YAMLError as exc:
            raise ValueError(f"Invalid YAML in {path}: {exc}") from exc

    if not isinstance(raw, dict):
        raise ValueError(f"Recipe {path} must be a YAML object, got {type(raw).__name__}")

    return _parse_recipe(raw, source_path=path)


def load_recipe_string(yaml_str: str, *, source_name: str = "<string>") -> RecipeDefinition:
    """Parse a recipe from a YAML string."""
    try:
        raw = yaml.safe_load(yaml_str)
    except yaml.YAMLError as exc:
        raise ValueError(f"Invalid YAML in {source_name}: {exc}") from exc

    if not isinstance(raw, dict):
        raise ValueError(f"Recipe must be a YAML object, got {type(raw).__name__}")

    return _parse_recipe(raw, source_path=Path(source_name))


# ---------------------------------------------------------------------------
# Scanning (security + structure)
# ---------------------------------------------------------------------------


def scan_recipe(recipe: RecipeDefinition) -> List[str]:
    """Security-scan a recipe for suspicious patterns.

    Returns a list of warnings. An empty list means no issues found.
    Inspired by goose's recipe scanner.
    """
    warnings: List[str] = []

    # Check version
    if not recipe.version:
        warnings.append("Missing recipe version")
    elif not re.match(r"^\d+\.\d+\.\d+$", recipe.version):
        warnings.append(f"Suspicious version format: '{recipe.version}'")

    # Check prompt and instructions for dangerous patterns
    dangerous = [
        (r"rm\s+-[rf]{2}\s+/", "recursive root delete"),
        (r"sudo\s+", "sudo usage"),
        (r"(?:curl|wget).*\|.*sh", "pipe-to-shell"),
        (r"eval\s+\$", "eval with variable"),
    ]
    for field_name, content in (("prompt", recipe.prompt), ("instructions", recipe.instructions)):
        for pattern, desc in dangerous:
            if re.search(pattern, content, re.IGNORECASE | re.DOTALL):
                warnings.append(f"Dangerous pattern in {field_name} ({desc}): '{pattern}'")

    # Validate tool references
    warnings.extend(recipe.validate_references())

    # Check for suspicious shell patterns in tools
    if "shell_exec" in recipe.tools and recipe.yolo_mode:
        warnings.append("Recipe uses shell_exec with yolo_mode — all commands auto-approved")

    return warnings


# ---------------------------------------------------------------------------
# Discovery
# ---------------------------------------------------------------------------


def discover_recipes(search_paths: List[Path]) -> Dict[str, RecipeDefinition]:
    """Discover all ``*.recipe.yaml`` files under the given paths.

    Returns a dict mapping recipe title to its definition.
    Duplicate titles get a ``(2)`` suffix.
    """
    recipes: Dict[str, RecipeDefinition] = {}
    for sp in search_paths:
        if not sp.exists():
            continue
        for yaml_path in sp.rglob("*.recipe.yaml"):
            try:
                recipe = load_recipe(yaml_path)
            except Exception as exc:
                logger.warning("Skipping %s: %s", yaml_path, exc)
                continue

            # Deduplicate titles
            key = recipe.title
            counter = 1
            while key in recipes:
                counter += 1
                key = f"{recipe.title} ({counter})"
            recipes[key] = recipe

    return recipes


# ---------------------------------------------------------------------------
# Internal helpers
# ---------------------------------------------------------------------------


def _validate_parameter_declaration(parameter: RecipeParameter, *, has_default: bool) -> None:
    """Validate metadata and an explicitly declared default for one parameter."""
    if parameter.input_type not in _TYPE_PREDICATES:
        raise ValueError(
            f"Invalid input_type '{parameter.input_type}' for parameter '{parameter.key}'"
        )
    if parameter.requirement not in {"required", "optional"}:
        raise ValueError(
            f"Invalid requirement '{parameter.requirement}' for parameter '{parameter.key}'"
        )
    if has_default:
        errors = parameter.validate_value(parameter.default)
        if errors:
            raise ValueError(f"Invalid default for parameter '{parameter.key}': {errors[0]}")


def _parse_tools(raw: Any) -> List[str]:
    """Validate and copy the recipe's tool-name collection."""
    if not isinstance(raw, list):
        raise ValueError(f"Recipe 'tools' must be a list of names, got {type(raw).__name__}")
    for index, tool in enumerate(raw):
        if not isinstance(tool, str):
            raise ValueError(
                f"Recipe 'tools' entry {index} must be a name (string), got {type(tool).__name__}"
            )
    return list(raw)


def _parse_max_iterations(raw: Dict[str, Any]) -> int:
    """Validate the optional positive iteration limit."""
    value = raw.get("max_iterations", 20)
    if isinstance(value, bool) or not isinstance(value, int):
        raise ValueError(f"Recipe 'max_iterations' must be an integer, got {type(value).__name__}")
    if value <= 0:
        raise ValueError(f"Recipe 'max_iterations' must be a positive integer, got {value}")
    return value


def _parse_min_r4_version(raw: Dict[str, Any]) -> Optional[str]:
    """Validate the optional minimum R4 version without coercing its type."""
    if "min_r4_version" not in raw:
        return None
    value = raw["min_r4_version"]
    if not isinstance(value, str):
        raise ValueError(f"Recipe 'min_r4_version' must be a string, got {type(value).__name__}")
    return value


def _parse_yolo_mode(raw: Dict[str, Any]) -> bool:
    """Validate the optional yolo-mode flag without truthiness coercion."""
    value = raw.get("yolo_mode", False)
    if not isinstance(value, bool):
        raise ValueError(f"Recipe 'yolo_mode' must be a boolean, got {type(value).__name__}")
    return value


def _parse_text_field(raw: Dict[str, Any], field_name: str, default: str) -> str:
    value = raw.get(field_name, default)
    if not isinstance(value, str):
        raise ValueError(f"{field_name} must be a string, got {type(value).__name__}")
    return value


def _parse_recipe(raw: Dict[str, Any], *, source_path: Optional[Path]) -> RecipeDefinition:
    """Parse a raw YAML dict into a RecipeDefinition."""
    version = str(raw.get("version", "1.0.0"))
    title = _parse_text_field(raw, "title", "")
    if not title:
        raise ValueError("Recipe must have a 'title' field")

    raw_parameters = raw.get("parameters", [])
    if not isinstance(raw_parameters, list):
        raise ValueError(
            f"Recipe 'parameters' must be a list of objects, got {type(raw_parameters).__name__}"
        )

    params = []
    seen_keys = set()
    for index, p in enumerate(raw_parameters):
        if not isinstance(p, dict):
            raise ValueError(
                f"Recipe 'parameters' entry {index} must be an object, got {type(p).__name__}"
            )
        key = _parse_text_field(p, "key", "")
        if key in seen_keys:
            raise ValueError(f"Duplicate parameter key: '{key}'")
        seen_keys.add(key)
        parameter = RecipeParameter(
            key=key,
            input_type=_parse_text_field(p, "input_type", "string"),
            requirement=_parse_text_field(p, "requirement", "optional"),
            default=p.get("default"),
            description=_parse_text_field(p, "description", ""),
        )
        _validate_parameter_declaration(parameter, has_default="default" in p)
        params.append(parameter)

    return RecipeDefinition(
        version=version,
        title=title,
        description=_parse_text_field(raw, "description", ""),
        instructions=_parse_text_field(raw, "instructions", ""),
        model=_parse_text_field(raw, "model", "rivault-gpt-oss-static"),
        parameters=params,
        tools=_parse_tools(raw.get("tools", [])),
        prompt=_parse_text_field(raw, "prompt", ""),
        min_r4_version=_parse_min_r4_version(raw),
        max_iterations=_parse_max_iterations(raw),
        yolo_mode=_parse_yolo_mode(raw),
        source_path=source_path,
        tools_declared="tools" in raw,
    )
