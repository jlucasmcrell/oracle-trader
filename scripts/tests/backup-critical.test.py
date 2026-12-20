from pathlib import Path
import importlib.util
import json

spec = importlib.util.spec_from_file_location('backup', Path(__file__).resolve().parents[1] / 'state-backup.py')
backup = importlib.util.module_from_spec(spec)
spec.loader.exec_module(backup)
assert 'ibkr-lab.json' in backup.CRITICAL and 'leadlag.json' in backup.CRITICAL
for damaged in (b'\x00'*1753492, b'{}', b'null', b'{"version":1}', b'not json'):
    try:
        backup.validate_critical('ibkr-lab.json',damaged)
    except ValueError:
        continue
    raise AssertionError('Damaged ledger accepted')
good = dict(version=1,config={'mode':'paper'},cash={},positions=[],trades=[],orders=[],live=[])
backup.validate_critical('ibkr-lab.json',json.dumps(good).encode())
print('Critical backup checks passed, including the October NUL failure')
