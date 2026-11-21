from pathlib import Path

import jsonschema

from phone_gateway.policy import load_tools

TOOLS = load_tools(Path(__file__).resolve().parent.parent / "tools.yaml")


def _enums(node):
    if isinstance(node, dict):
        if "enum" in node:
            yield node["enum"]
        for v in node.values():
            yield from _enums(v)
    elif isinstance(node, list):
        for v in node:
            yield from _enums(v)


def test_no_yaml_boolean_surprises_in_enums():
    # YAML 1.1 turns unquoted on/off/yes/no into booleans; every enum here is string-valued.
    for name, spec in TOOLS.items():
        for enum in _enums(spec["args_schema"]):
            assert all(isinstance(v, str) for v in enum), f"{name}: {enum}"


def test_torch_accepts_documented_values_only():
    v = jsonschema.Draft202012Validator(TOOLS["phone.torch"]["args_schema"])
    assert all(v.is_valid({"state": s}) for s in ("on", "off", "toggle"))
    assert not v.is_valid({"state": True}) and not v.is_valid({"state": "blink"})


def test_every_tool_schema_is_closed_and_milestone_set():
    for name, spec in TOOLS.items():
        assert spec["args_schema"].get("additionalProperties") is False, name
        assert spec["milestone"] in ("M1", "M3"), name
