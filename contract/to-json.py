"""connector-v1.yaml is the text; the tester reads the same thing as JSON, so that it needs no package. After every change:  python contract/to-json.py"""
import json
from pathlib import Path

import yaml

here = Path(__file__).parent
text = json.dumps(yaml.safe_load((here / "connector-v1.yaml").read_text(encoding="utf-8")), ensure_ascii=False, indent=1)
(here / "connector-v1.json").write_text(text + "\n", encoding="utf-8", newline="\n")
