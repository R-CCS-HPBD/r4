"""ADR-128 D-1: shell warnings name mini-RiVault's model sandbox."""

from r4.companion.harness.sensors import QualitySensor


def test_model_download_warning_names_mini_rivault() -> None:
    warning = QualitySensor().pre_execution(
        "shell_exec",
        {"command": "wget https://huggingface.co/model"},
    )

    assert warning is not None
    assert "No Model Downloads Inside mini-RiVault" in warning
    assert "No Model Downloads Inside RiVault" not in warning
    assert "Models should be staged via `r4 model stage`, not downloaded directly." in warning
