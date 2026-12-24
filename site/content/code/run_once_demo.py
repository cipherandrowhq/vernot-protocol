# Runs run_once.py in an empty folder: python run_once_demo.py
import os, sys, tempfile
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
os.chdir(tempfile.mkdtemp())
from run_once import run_once

paid = []

def pay(key, args):
    paid.append(key)
    return {"payment": len(paid)}

def pay_then_time_out(key, args):
    paid.append(key)
    raise TimeoutError("no answer from the bank")

def attempt(*a):
    try:
        print(run_once(*a), "| payments made:", len(paid))
    except Exception as e:
        print(type(e).__name__ + ":", e, "| payments made:", len(paid))

first = {"to": "acct_9", "amount": "1200.00"}
attempt("pay:INV-204", first, pay)
attempt("pay:INV-204", first, pay)
attempt("pay:INV-204", {**first, "amount": "1250.00"}, pay)
attempt("pay:INV-205", first, pay_then_time_out)
attempt("pay:INV-205", first, pay)
