import pytest
from pathlib import Path
from phone_gateway.policy import Policy, load_tools, hash_token
from phone_gateway.protocol import ErrorCode

TOOLS = load_tools(Path(__file__).resolve().parent.parent / "tools.yaml")

def make_policy(tmp_path, enabled_milestones=("M1",), clock=None):
    if clock is None:
        clock = [0.0]
    agents = {
        "neon": {"token_sha256": hash_token("tok-neon"), "tools": ["phone_notify", "phone_ring", "phone_torch"]},
        "claude": {"token_sha256": hash_token("tok-claude"), "tools": ["*"]},
    }
    return Policy(
        tools=TOOLS,
        agents=agents,
        lock_path=tmp_path / "lock",
        enabled_milestones=enabled_milestones,
        clock=lambda: clock[0],
    )

def test_authenticate_good_token(tmp_path):
    p = make_policy(tmp_path)
    assert p.authenticate("tok-neon") == "neon"
    assert p.authenticate("tok-claude") == "claude"

def test_authenticate_bad_token(tmp_path):
    p = make_policy(tmp_path)
    assert p.authenticate("tok-wrong") is None

def test_authenticate_none(tmp_path):
    p = make_policy(tmp_path)
    assert p.authenticate(None) is None

def test_unknown_tool(tmp_path):
    p = make_policy(tmp_path)
    d = p.decide("neon", "phone.missing", {})
    assert not d.allowed
    assert d.code == ErrorCode.UNKNOWN_TOOL

def test_agent_tool_denied(tmp_path):
    p = make_policy(tmp_path)
    d = p.decide("neon", "phone.read_notifications", {})
    assert not d.allowed
    assert d.code == ErrorCode.DENIED

def test_bad_args(tmp_path):
    p = make_policy(tmp_path)
    d = p.decide("neon", "phone.ring", {"seconds": 99})
    assert not d.allowed
    assert d.code == ErrorCode.BAD_ARGS

def test_defaults_applied(tmp_path):
    p = make_policy(tmp_path)
    d = p.decide("neon", "phone.ring", {})
    assert d.allowed
    assert d.args["override_silent"] is True

def test_tier_override(tmp_path):
    p = make_policy(tmp_path)
    d_coarse = p.decide("claude", "phone.location", {})
    assert d_coarse.allowed and d_coarse.tier == "auto"
    d_fine = p.decide("claude", "phone.location", {"precision": "fine"})
    assert d_fine.allowed and d_fine.tier == "confirm"

def test_milestone_unsupported(tmp_path):
    p = make_policy(tmp_path)
    d = p.decide("claude", "phone.send_sms", {"to": "1", "text": "hi"})
    assert not d.allowed
    assert d.code == ErrorCode.UNSUPPORTED
    d2 = p.decide("claude", "phone.screen_context", {})
    assert not d2.allowed
    assert d2.code == ErrorCode.UNSUPPORTED

def test_milestone_enabled(tmp_path):
    p = make_policy(tmp_path, enabled_milestones=("M1", "M3"))
    d = p.decide("claude", "phone.send_sms", {"to": "1", "text": "hi"})
    assert d.allowed
    assert d.extra_confirm == "biometric"
    d2 = p.decide("claude", "phone.screen_context", {})
    assert d2.allowed

def test_launch_app_deny(tmp_path):
    p = make_policy(tmp_path)
    d = p.decide("claude", "phone.launch_app", {"package": "com.android.settings"})
    assert not d.allowed
    assert d.code == ErrorCode.DENIED
    d2 = p.decide("claude", "phone.launch_app", {"package": "com.x8bit.bitwarden"})
    assert not d2.allowed
    assert d2.code == ErrorCode.DENIED

def test_launch_app_allowed(tmp_path):
    p = make_policy(tmp_path)
    d = p.decide("claude", "phone.launch_app", {"package": "com.spotify.music"})
    assert d.allowed

def test_clock_actions(tmp_path):
    p = make_policy(tmp_path)
    assert p.decide("claude", "phone.set_timer", {"seconds": 300}).allowed
    assert p.decide("claude", "phone.set_alarm", {"hour": 7, "minute": 0, "label": "Wake up"}).allowed
    for seconds in (0, 86401, 1.5):
        assert p.decide("claude", "phone.set_timer", {"seconds": seconds}).code == ErrorCode.BAD_ARGS
    for args in ({"hour": 24, "minute": 0}, {"hour": 7, "minute": 60}, {"hour": 7.5, "minute": 0}, {"hour": 7, "minute": 0, "days": [1]}):
        assert p.decide("claude", "phone.set_alarm", args).code == ErrorCode.BAD_ARGS

def test_launch_app_bad_args(tmp_path):
    p = make_policy(tmp_path)
    d = p.decide("claude", "phone.launch_app", {"package": "com.spotify.music", "uri": "tel:1"})
    assert not d.allowed
    assert d.code == ErrorCode.BAD_ARGS

def test_lock(tmp_path):
    p = make_policy(tmp_path)
    assert not p.locked()
    p.lock()
    assert p.locked()
    d = p.decide("claude", "phone.battery", {})
    assert not d.allowed
    assert d.code == ErrorCode.LOCKED
    p.unlock()
    assert not p.locked()
    d2 = p.decide("claude", "phone.battery", {})
    assert d2.allowed

def test_rate_limit(tmp_path):
    clock = [0.0]
    p = make_policy(tmp_path, clock=clock)
    for i in range(3):
        d = p.decide("neon", "phone.ring", {})
        assert d.allowed, f"call {i+1} should be allowed"
    d4 = p.decide("neon", "phone.ring", {})
    assert not d4.allowed
    assert d4.code == ErrorCode.DENIED
    clock[0] = 601.0
    d5 = p.decide("neon", "phone.ring", {})
    assert d5.allowed

def test_rate_limit_per_agent(tmp_path):
    clock = [0.0]
    p = make_policy(tmp_path, clock=clock)
    for i in range(3):
        d = p.decide("neon", "phone.ring", {})
        assert d.allowed
    d = p.decide("claude", "phone.ring", {})
    assert d.allowed
