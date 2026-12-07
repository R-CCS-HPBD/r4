"""Environment-driven LoRA training entry for the generic fine-tune wrapper.

Dataset rows contain either ``text`` or ``prompt`` plus ``response``. Invalid
rows fail before GPU work starts. Training is full-bf16 LoRA without quantized
checkpoints; adapter weights save only after a successful run.
"""

from __future__ import annotations

import json
import os
import sys
from pathlib import Path


def _required(name: str) -> str:
    value = os.environ.get(name, "").strip()
    if not value:
        print(f"FATAL: {name} is required", file=sys.stderr)
        sys.exit(2)
    return value


def _load_rows(path: Path) -> list[dict]:
    rows: list[dict] = []
    with path.open() as fh:
        for lineno, line in enumerate(fh, 1):
            line = line.strip()
            if not line:
                continue
            try:
                obj = json.loads(line)
            except json.JSONDecodeError as exc:
                raise SystemExit(f"FATAL: dataset line {lineno}: bad JSON: {exc}") from exc
            if "text" in obj and isinstance(obj["text"], str):
                rows.append({"text": obj["text"]})
            elif isinstance(obj.get("prompt"), str) and isinstance(obj.get("response"), str):
                rows.append({"text": f"{obj['prompt']}\n{obj['response']}"})
            else:
                raise SystemExit(
                    f"FATAL: dataset line {lineno}: need 'text' or 'prompt'+'response'"
                )
    if not rows:
        raise SystemExit("FATAL: dataset is empty")
    return rows


def main() -> None:
    model_path = Path(_required("R4_FINETUNE_MODEL_PATH"))
    dataset_path = Path(_required("R4_FINETUNE_DATASET_PATH"))
    adapter_out = Path(_required("R4_FINETUNE_ADAPTER_OUT"))
    rank = int(_required("R4_FINETUNE_RANK"))
    epochs = float(_required("R4_FINETUNE_EPOCHS"))
    max_seq_len = int(_required("R4_FINETUNE_MAX_SEQ_LEN"))
    for p, label in ((model_path, "model"), (dataset_path, "dataset")):
        if not p.exists():
            raise SystemExit(f"FATAL: {label} path does not exist: {p}")
    if rank not in (8, 16, 32, 64):
        raise SystemExit(f"FATAL: rank {rank} not in {{8,16,32,64}}")
    if not (0 < epochs <= 3):
        raise SystemExit(f"FATAL: epochs {epochs} not in (0, 3]")
    if not (512 <= max_seq_len <= 4096):
        raise SystemExit(f"FATAL: max_seq_len {max_seq_len} not in [512, 4096]")

    rows = _load_rows(dataset_path)

    import torch  # noqa: PLC0415 — inside the training image only
    from datasets import Dataset  # noqa: PLC0415
    from peft import LoraConfig, get_peft_model  # noqa: PLC0415
    from transformers import (  # noqa: PLC0415
        AutoModelForCausalLM,
        AutoTokenizer,
        Trainer,
        TrainingArguments,
    )

    tokenizer = AutoTokenizer.from_pretrained(model_path)
    model = AutoModelForCausalLM.from_pretrained(
        model_path,
        dtype=torch.bfloat16,
        device_map="auto",
    )
    model.config.use_cache = False
    model.gradient_checkpointing_enable()

    lora_cfg = LoraConfig(
        r=rank,
        lora_alpha=2 * rank,
        lora_dropout=0.05,
        target_modules="all-linear",
        task_type="CAUSAL_LM",
    )
    model = get_peft_model(model, lora_cfg)
    model.print_trainable_parameters()
    ds = Dataset.from_list(rows)

    def _tokenize(batch: dict) -> dict:
        out = tokenizer(
            batch["text"],
            truncation=True,
            max_length=max_seq_len,
            padding="max_length",
        )
        out["labels"] = [list(ids) for ids in out["input_ids"]]
        return out

    tokenized = ds.map(_tokenize, remove_columns=ds.column_names)
    num_gpus = max(1, torch.cuda.device_count())
    args = TrainingArguments(
        output_dir=str(adapter_out / "_trainer_state"),
        per_device_train_batch_size=1,
        gradient_accumulation_steps=8,
        num_train_epochs=epochs,
        learning_rate=2e-4,
        logging_steps=5,
        save_strategy="no",
        bf16=True,
        report_to=[],
        remove_unused_columns=False,
    )
    trainer = Trainer(model=model, args=args, train_dataset=tokenized)
    trainer.train()

    adapter_out.mkdir(parents=True, exist_ok=True)
    model.save_pretrained(adapter_out)
    tokenizer.save_pretrained(adapter_out)
    print(
        "RESULT "
        + json.dumps(
            {
                "status": "completed",
                "adapter_out": str(adapter_out),
                "rows": len(rows),
                "rank": rank,
                "epochs": epochs,
                "max_seq_len": max_seq_len,
                "gpus": num_gpus,
            }
        )
    )


if __name__ == "__main__":
    main()
