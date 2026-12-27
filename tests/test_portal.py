"""Pairing tests. No network, OAuth account, real tokens, or notes required."""
import concurrent.futures
import json
import os
import secrets
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

os.environ.update(PORTAL_ORIGIN="https://portal.example", OWNER_EMAIL="owner@example.org",
                  GOOGLE_CLIENT_ID="example.apps.googleusercontent.com")
import portal


class PortalTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        portal.STATE = Path(tmp.name)
        vault = {"settings":{"encrypt":True}, "slots":{"a":{"device":"one"}, "b":{"device":"two"}}}
        (portal.STATE/"vaults.json").write_text(json.dumps({"pilot":vault}))
        portal.init()
        self.secret = secrets.token_hex(32)
        self.code = portal.digest(self.secret)
        portal.pair("start", {"challenge":self.code, "label":"Phone"})
        self.choice = {"challenge":self.code, "vault":"pilot"}

    def test_approval_requires_subject_and_valid_vault(self):
        self.assertFalse(portal.pair("approve",self.choice))
        with self.assertRaises(KeyError):
            portal.pair("approve", dict(self.choice,vault="unlisted"),"owner")
        self.assertIn("code",portal.pair("inspect",self.choice,"owner"))
        self.assertNotIn("settings",portal.pair("inspect",self.choice,"owner"))
        self.assertFalse(portal.pair("claim",{"secret":self.code}))
        self.assertNotIn("settings",portal.pair("claim",{"secret":self.secret}))

    def test_only_one_concurrent_claim(self):
        portal.pair("approve",self.choice,"owner")
        self.assertFalse(portal.pair("approve",self.choice,"owner"))
        with concurrent.futures.ThreadPoolExecutor(5) as workers:
            replies = list(workers.map(lambda _:portal.pair("claim",{"secret":self.secret}), range(5)))
        self.assertEqual(sum(bool(r) for r in replies),1)
        self.assertEqual(next(r for r in replies if r)["settings"]["device"],"one")
        self.assertFalse(portal.pair("claim",{"secret":self.secret}))

    def test_revoke_is_scoped_and_spent_slots_stay_spent(self):
        portal.pair("approve",self.choice,"owner")
        portal.pair("claim",{"secret":self.secret})
        with patch("subprocess.run") as run:
            self.assertFalse(portal.pair("revoke",{"slot":"a"},"other"))
            self.assertFalse(portal.pair("revoke",{"slot":"outside"},"owner"))
            run.assert_not_called()
            self.assertTrue(portal.pair("revoke",{"slot":"a"},"owner"))
            run.assert_called_once()
        self.assertEqual(portal.pair("list",{},"owner")["devices"],[])
        other = "a"*64
        payload = dict(self.choice,challenge=portal.digest(other))
        portal.pair("start",dict(payload,label="Second computer"))
        portal.pair("approve",payload,"owner")
        self.assertEqual(portal.pair("claim",{"secret":other})["settings"]["device"],"two")

    def test_expired_authorization_cannot_be_collected(self):
        portal.pair("approve",self.choice,"owner")
        with patch("portal.time.time",return_value=portal.time.time()+portal.PAIR_TTL+2):
            self.assertFalse(portal.pair("claim",{"secret":self.secret}))

    def test_google_identity_is_verified_and_nonce_bound(self):
        claims = dict(iss="https://accounts.google.com",sub="owner-id",nonce=portal.digest("random"),
                      email=portal.OWNER,email_verified=True)
        with patch("portal.jwt.get_unverified_header",return_value={"kid":"key","alg":"RS256"}), \
             patch.object(portal.KEYS,"get_signing_key"), patch("portal.jwt.decode",return_value=claims) as dec:
            self.assertEqual(portal.login("jwt","random"),"owner-id")
            self.assertEqual(dec.call_args.kwargs["audience"],portal.CLIENT)
            self.assertEqual(dec.call_args.kwargs["algorithms"],["RS256"])
            for invalid in ({"iss":"https://untrusted.example"},{"email":"attacker@example.org"},
                            {"email_verified":False},{"nonce":"wrong"}):
                dec.return_value={**claims,**invalid}
                with self.assertRaises(ValueError):
                    portal.login("jwt","random")
