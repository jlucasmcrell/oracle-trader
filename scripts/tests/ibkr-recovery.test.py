"""Offline fixtures, no dependency on the workstation or a real archive."""
import importlib.util
from pathlib import Path
import unittest

spec = importlib.util.spec_from_file_location('ibkr_recover', Path(__file__).resolve().parents[1]/'ibkr-recover.py')
r = importlib.util.module_from_spec(spec)
spec.loader.exec_module(r)


class RecoveryTests(unittest.TestCase):
    def test_sequence(self):
        lines = [f'[2026-10-30T20:40:00.000Z] [log] [ibkr-lab] paper; scan {i}; 25/30 fresh pairs; 0 pending; 58 paper positions; 228 closed'.encode()
                 for i in range(25720,25804)]
        r.reconcile_gap(lines)
        with self.assertRaises(ValueError):
            r.reconcile_gap(lines[1:])
        lines[35] = lines[35].replace(b'0 pending', b'1 pending')
        with self.assertRaises(ValueError):
            r.reconcile_gap(lines)

    def test_finals(self):
        rows = [dict(event_contract=f'S{i}',date='2026-10-31',subtype=side,settlement_price=p,
                     expiration_date='2026-10-31T03:00:00-05:00')
                for i in range(44) for side,p in [('YES',0),('NO',1)]]
        self.assertEqual(len(r.settlements(rows)),44)
        for invalid in [rows[:-1],rows+[rows[-1]], rows[:-1]+[{**rows[-1],'settlement_price':0}],
                        rows[:-1]+[{**rows[-1],'settlement_price':0.5}]]:
            with self.assertRaises(ValueError):
                r.settlements(invalid)

    def test_accounting(self):
        s = dict(version=1,config=dict(r.PAPER),orders=[],live=[],scans=25720,
                 positions=[dict(id=i,strategy='fade',entry=.88,entryFee=.01,quantity=1) for i in range(58)],
                 trades=[dict(id=i,strategy='fade',quantity=1,net=.1,entry=.89,fees=.01,exit=1)
                         for i in range(58,286)], cash={'fade':1000-58*.89+228*.1})
        r.validate(s,False)
        with self.assertRaises(ValueError):
            r.validate({**s,'live':[{}]},False)
        with self.assertRaises(ValueError):
            r.validate({**s,'config':dict(r.PAPER,mode='live')},False)
        with self.assertRaises(ValueError):
            r.validate({**s,'cash':{'fade':999}},False)


if __name__=='__main__':
    unittest.main()
