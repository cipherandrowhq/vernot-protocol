import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
KIT = os.path.dirname(os.path.dirname(HERE))
for p in (os.path.join(KIT, "vernot-py"), os.path.join(KIT, "vernot-evidence"), os.path.dirname(HERE)):
    if p not in sys.path:
        sys.path.insert(0, p)
