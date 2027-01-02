from vernot.cli import main


def test_unknown_command_is_named_before_usage():
    errors = []
    output = []
    assert main(["frobnicate"], output.append, errors.append) == 2
    assert output == []
    assert errors[0].splitlines()[:2] == ["unknown command frobnicate", "usage:"]
