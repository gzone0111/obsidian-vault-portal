import secrets
from unittest.mock import patch
import test_portal as tests
portal=tests.portal
import unittest


class Mobile(unittest.TestCase):
    setUp = tests.PortalTest.setUp

    def begin(self):
        secret = secrets.token_hex(32)
        challenge = portal.digest(secret)
        portal.pair("start", {"challenge":challenge, "label":"Phone","flow":"return"})
        return challenge, secret

    def test_same_device_and_one_time(self):
        ch, sec = self.begin()
        self.assertFalse(portal.pair("approve",dict(challenge=ch,vault="pilot"),"owner"))
        self.assertFalse(portal.pair("handoff",{"challenge":ch}))
        grant = portal.pair("handoff",{"challenge":ch},"owner")["grant"]
        self.assertFalse(portal.pair("claim",{"secret":sec}))
        self.assertFalse(portal.pair("claim",{"secret":sec,"grant":"0"*64}))
        self.assertFalse(portal.pair("claim",{"secret":"f"*64,"grant":grant}))
        self.assertFalse(portal.pair("handoff",{"challenge":ch},"owner"))
        reply = portal.pair("claim",{"secret":sec,"grant":grant})
        self.assertEqual(reply["vault"],"pilot")
        self.assertFalse(portal.pair("claim",{"secret":sec,"grant":grant}))

    def test_google_return_after_six_minutes(self):
        ch, sec = self.begin()
        with patch("portal.time.time",return_value=portal.time.time()+360):
            self.assertIn("grant",portal.pair("handoff",{"challenge":ch},"owner"))

    def test_old_link_cannot_start_automatic_sync(self):
        self.assertFalse(portal.pair("handoff",self.choice,"owner"))
        self.assertIsNone(portal.pair("handoff",{"challenge":"f"*64},"owner"))

    def test_expired_pairing_and_unknown_challenge_are_distinct_from_approval(self):
        challenge,secret=self.begin()
        with patch("portal.time.time",return_value=portal.time.time()+portal.PAIR_TTL+5):
            self.assertFalse(portal.pair("inspect",{"challenge":challenge},"owner"))
            self.assertFalse(portal.pair("handoff",{"challenge":challenge},"owner"))
            self.assertFalse(portal.pair("claim",{"secret":secret,"grant":"0"*64}))

    def test_expired_tab_does_not_overwrite_new_pairing(self):
        first, secret=self.begin()
        second, other=self.begin()
        first_grant=portal.pair("handoff",{"challenge":first},"owner")["grant"]
        self.assertNotIn("settings",portal.pair("claim",{"secret":other,"grant":first_grant}) or {})
        second_grant=portal.pair("handoff",{"challenge":second},"owner")["grant"]
        self.assertFalse(portal.pair("claim",{"secret":secret,"grant":second_grant}))
        self.assertTrue(portal.pair("claim",{"secret":other,"grant":second_grant}))
