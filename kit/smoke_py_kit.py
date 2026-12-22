# SPDX-License-Identifier: Apache-2.0
"""Builds a Python kit's wheel, installs it in a clean venv and runs the README's "Try it" snippet from outside
the source tree. A missing file, undeclared dependency or broken snippet fails here, not on a user's machine.
    python kit/smoke_py_kit.py kit/vernot-evidence [extra wheel dirs, installed first]"""
import re, subprocess, sys, tempfile, zipfile
from pathlib import Path

kit = Path(sys.argv[1]).resolve()
work = Path(tempfile.mkdtemp(prefix="pykit-smoke-"))
run = lambda *a, **k: subprocess.run(a, check=True, text=True, **k)

def wheel(d: Path) -> Path:
    out = work / d.name
    run(sys.executable, "-m", "build", "--wheel", "--outdir", str(out), str(d), capture_output=True)
    return next(out.glob("*.whl"))

wheels = [wheel(Path(p).resolve()) for p in sys.argv[2:]] + [wheel(kit)]
names = zipfile.ZipFile(wheels[-1]).namelist()
pkg = kit.name.replace("-", "_")
for need in (f"{pkg}/__init__.py", f"{pkg}/py.typed"):
    assert need in names, f"wheel is missing {need}"
assert any(n.endswith("/licenses/LICENSE") or n.endswith("LICENSE") for n in names), "wheel carries no LICENSE"

venv = work / "venv"
run(sys.executable, "-m", "venv", str(venv))
py = str(venv / "bin" / "python")
run(py, "-m", "pip", "install", "-q", *map(str, wheels))
text = (kit / "README.md").read_text()
m = re.search(r"^## Try it.*?^```python\n(.*?)^```", text, re.S | re.M)
assert m, "README has no ## Try it section with a python block"
snippet = work / "try.py"
snippet.write_text(m.group(1))
out = run(py, str(snippet), cwd=work, capture_output=True).stdout
print(out, end="")
assert "trail ok: true" in out, "the README snippet did not report a good trail"
print(f"ok: {kit.name} wheel installs in a clean venv and runs its README snippet")
