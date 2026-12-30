"""Offline Mac alert checks. Never start the evaluator or use a real account."""
import io
import json
import os
import runpy
import sys
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest
from unittest.mock import patch

try:
    import requests
    import dotenv
    AVAILABLE = sys.platform == "darwin"
except ImportError:
    AVAILABLE = False


@unittest.skipUnless(AVAILABLE, "Use the Mac alert virtual environment")
class MacAlerts(unittest.TestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        folder = Path(temp.name) / ".trademirror"
        folder.mkdir()
        for filename, content in [
            ("oanda-api-key.txt", "first\nmetadata\n"),
            ("telegram-bot-token.txt", "bot\n"),
            ("telegram-chat-id.txt", "destination\n"),
        ]:
            (folder / filename).write_text(content)
        self.folder = folder
        with patch.dict(os.environ, {"HOME": temp.name, "OANDA_API_TOKEN": "wrong"}, clear=True), \
             patch.object(requests.sessions.Session, "request", side_effect=AssertionError("Network disabled")):
            script = Path(__file__).resolve().parents[1] / "TradeMirror_Alert_Test" / "price_alert.py"
            self.module = runpy.run_path(str(script))

    def test_mac_uses_home_files_even_with_shell_override(self):
        self.assertEqual(self.module["OANDA_API_TOKEN"], "first")
        self.assertEqual(self.module["mac_credential"]("telegram-bot-token.txt"), "bot")
        self.assertEqual(self.module["mac_credential"]("telegram-chat-id.txt"), "destination")
        (self.folder / "oanda-api-key.txt").write_text("\n")
        with self.assertRaises(ValueError):
            self.module["mac_credential"]("oanda-api-key.txt")

    def test_single_engine_lock(self):
        guard = self.module["guard_mac_supervisor"]
        with guard():
            with self.assertRaises(SystemExit):
                guard()
        with guard():
            pass

    def test_already_fired_alert_is_not_rearmed(self):
        active = self.module["is_active_untriggered"]
        self.assertFalse(active({"active": True, "status": "triggered"}))
        self.assertTrue(active({"active": True, "status": "watching"}))

    def fixture_alert(self, direction, **fields):
        return dict(id=direction, name="Fixture", direction=direction, instrument="EUR_USD",
                    active=True, status="watching", price=1.1, notifications={}, **fields)

    def test_directional_alert_arms_then_logs_once(self):
        self.module["save_alerts"]([self.fixture_alert("above")])
        with patch.object(requests.sessions.Session, "request", side_effect=AssertionError("Network disabled")):
            for price in (1.2, 1.05, 1.11, 1.12):
                self.module["handle_price_update"]("EUR_USD", price)
        events = self.module["load_alert_log"]()
        self.assertEqual(len(events), 1)
        self.assertEqual(events[0]["hit_price"], 1.11)
        self.assertEqual(self.module["load_alerts"]()[0]["status"], "triggered")

    def test_crossing_requires_a_side_change(self):
        alert = self.fixture_alert("crosses")
        observed = [self.module["alert_hit"](price, alert) for price in (1.05, 1.09, 1.12)]
        self.assertEqual(observed, [False, False, True])

    def test_touch_handles_exact_first_tick_gap_return_and_precision(self):
        hit = self.module["alert_hit"]
        alert = self.fixture_alert("touches")
        self.assertTrue(hit(1.1, alert))
        self.assertTrue(hit((1.09 + 1.11) / 2, alert))
        self.assertEqual([hit(p, alert) for p in [1.3, 1.2, 1.05, 1.15]], [False, False, True, True])
        alert["price"] = 1.4
        self.assertFalse(hit(1.39, alert))
        self.assertTrue(hit(1.4, alert))
        self.assertFalse(hit(1.1, self.fixture_alert("crosses")))

    def test_multiple_levels_on_one_tick_log_and_route_once_per_hit(self):
        handle = self.module["handle_price_update"]
        pipe = io.StringIO()
        alerts = [dict(self.fixture_alert("touches"), id=str(i), name=name, price=price,
                       instrument="US500", stream_instrument="SPX500_USD",
                       notifications={"telegram": True, "mac": True, "in_app": True})
                  for i, (name, price) in enumerate([("Yesterday High", 110), ("Yesterday Low", 90),
                                                    ("Last Week High", 120), ("Last Week Low", 80)])]
        alerts[0]["sound"] = "bell"
        self.assertEqual(self.module["get_active_instruments"](alerts), "SPX500_USD")
        self.module["save_alerts"](alerts)
        with patch.dict(handle.__globals__, {"_notification_pipe": pipe}), \
             patch.object(requests, "post") as telegram:
            handle("EUR_USD", 110)
            for price in (100, 110, 110, 121, 79, 120):
                handle("SPX500_USD", price)
            self.assertEqual(telegram.call_count, 4)
            self.assertIn("Yesterday High", telegram.call_args_list[0].kwargs["data"]["text"])
        events = [json.loads(line) for line in pipe.getvalue().splitlines()]
        self.assertCountEqual([e["title"] for e in events], [a["name"] for a in alerts])
        self.assertIn("US500", events[0]["body"])
        self.assertEqual(events[0]["sound"], "bell")
        self.assertEqual(events[1]["sound"], "chime")
        self.assertEqual(self.module["get_active_instruments"](self.module["load_alerts"]()), "")
        self.assertEqual(len(self.module["load_alert_log"]()), 4)

    def preset(self, name="Yesterday High", **extra):
        return dict(self.fixture_alert("touches"), level_key=name, name=name, id=name,
                    notifications={"telegram": True, "mac": True, "in_app": True},
                    created_at_utc=self.module["utc_now"](), **extra)

    def test_preset_repeats_after_leaving_and_deduplicates_held_quotes_across_restart(self):
        handle = self.module["handle_price_update"]
        pipe = io.StringIO()
        self.module["save_alerts"]([self.preset()])
        with patch.dict(handle.__globals__, {"_notification_pipe": pipe}), \
             patch.object(requests, "post") as telegram:
            for price in [1.10, 1.10, (1.09 + 1.11) / 2]:
                handle("EUR_USD", price)
            self.module["crosses_last_side"].clear()
            for price in [1.10, 1.09, 1.10, 1.10, 1.11, 1.09, 1.11]:
                handle("EUR_USD", price)
            self.assertEqual(telegram.call_count, 4)
            self.assertIn("Yesterday High · 2nd touch", telegram.call_args_list[1].kwargs["data"]["text"])
            row, = self.module["load_alerts"]()
            self.assertEqual((row["status"], row["active"], row["level_touch_count"]), ("watching", True, 4))
            self.module["save_alerts"]([dict(row, status="paused", active=False)])
            handle("EUR_USD", 1.10)
            self.assertEqual(telegram.call_count, 4)
        events = [json.loads(line) for line in pipe.getvalue().splitlines()]
        self.assertEqual([e["title"] for e in events],
                         [f"EUR/USD · Yesterday High · {n} touch" for n in ("1st", "2nd", "3rd", "4th")])
        self.assertIn("Level 1.1", events[2]["body"])
        history = self.module["load_alert_log"]()
        self.assertEqual([e["touch_number"] for e in history], [1, 2, 3, 4])
        self.assertEqual(len({e["event_id"] for e in history}), 4)
        self.assertEqual([self.module["ordinal"](i) for i in (11, 12, 13, 21, 22, 23, 111)],
                         ["11th", "12th", "13th", "21st", "22nd", "23rd", "111th"])

    def test_touch_direction_reaches_mac_telegram_and_history(self):
        handle = self.module["handle_price_update"]
        for quotes, expected in [
            ([1.11, 1.10], "From above"),
            ([1.09, 1.10], "From below"),
            ([1.11, 1.09], "From above"),
            ([1.09, 1.11], "From below"),
            ([1.10], "Direction unknown"),
        ]:
            with self.subTest(quotes=quotes):
                pipe = io.StringIO()
                custom = dict(self.fixture_alert("touches"), notifications={"telegram": True, "mac": True})
                self.module["crosses_last_side"].clear()
                self.module["save_alerts"]([self.preset(), custom])
                self.module["save_alert_log"]([])
                with patch.dict(handle.__globals__, {"_notification_pipe": pipe}), \
                     patch.object(requests, "post") as telegram:
                    for price in quotes + [quotes[-1]]:
                        handle("EUR_USD", price)
                events = [json.loads(line) for line in pipe.getvalue().splitlines()]
                self.assertEqual([event["title"] for event in events],
                                 ["EUR/USD · Yesterday High · 1st touch", "Fixture"])
                self.assertEqual(telegram.call_count, 2)
                for event, call in zip(events, telegram.call_args_list):
                    self.assertTrue(event["body"].startswith(expected + " · "))
                    self.assertIn(event["body"], call.kwargs["data"]["text"])
                logs = self.module["load_alert_log"]()
                self.assertEqual([hit["touch_approach"] for hit in logs], [expected, expected])
                self.assertEqual(logs[0]["body"], events[0]["body"])
                self.assertEqual(self.module["load_alerts"]()[1]["touch_approach"], expected)

    def test_previous_side_survives_restart_but_not_a_new_target(self):
        # Both rows have just been read back from disk. Only the unchanged
        # weekly target may use the side observed before the daily refresh.
        now = datetime.now(timezone.utc)
        rows = [self.preset(key, level_side=1, level_refreshed_at_utc="2001-01-01T00:00:00Z")
                for key in ("Yesterday High", "Last Week High")]
        rows[0]["price"] = 1.09
        self.module["save_alerts"](rows)
        refresh = self.module["refresh_due_levels"]
        with patch.dict(refresh.__globals__, {"completed_level_range": lambda *_: {"high": 1.10}}):
            refresh(now)
        with patch.object(requests, "post"):
            self.module["handle_price_update"]("EUR_USD", 1.10)
        self.assertEqual([h["touch_approach"] for h in self.module["load_alert_log"]()],
                         ["Direction unknown", "From above"])

    def test_retouch_uses_the_latest_approach_for_each_level(self):
        handle = self.module["handle_price_update"]
        self.module["save_alerts"]([self.preset(), dict(self.preset("Last Week Low"), price=1.08)])
        with patch.object(requests, "post"):
            for price in [1.09, 1.10, 1.10, 1.11, 1.10, 1.09, 1.08, 1.07, 1.08]:
                handle("EUR_USD", price)
        self.assertEqual([(h["level_key"], h["touch_number"], h["touch_approach"])
                          for h in self.module["load_alert_log"]()], [
            ("Yesterday High", 1, "From below"), ("Yesterday High", 2, "From above"),
            ("Last Week Low", 1, "From above"), ("Last Week Low", 2, "From below"),
        ])

    def test_independent_level_counts_and_one_shot_custom_alert(self):
        handle = self.module["handle_price_update"]
        self.module["save_alerts"]([self.preset(), self.preset("Last Week High"), self.fixture_alert("touches")])
        with patch.object(requests, "post") as telegram:
            for price in [1.10, 1.11, 1.10]:
                handle("EUR_USD", price)
            self.assertEqual(telegram.call_count, 4)
        rows = self.module["load_alerts"]()
        self.assertEqual([a.get("level_touch_count") for a in rows], [2, 2, None])
        self.assertEqual(rows[-1]["status"], "triggered")

    def test_reset_uses_new_york_6pm_across_dst(self):
        reset = self.module["level_reset_at"]
        for day, hour in [("2026-01-15", 23), ("2026-03-08", 22), ("2026-07-04", 22), ("2026-11-01", 23)]:
            at = datetime.fromisoformat(f"{day}T{hour}:00:00+00:00")
            before = at.replace(hour=hour-1, minute=59, second=59)
            self.assertLess(reset(before), before)
            self.assertEqual(reset(at), at)
            self.assertEqual(reset(at.replace(minute=43)), at)

    def test_refresh_is_atomic_retries_and_keeps_an_unchanged_held_weekly_level_latched(self):
        refresh = self.module["refresh_due_levels"]
        at = datetime(2026, 12, 30, 23, tzinfo=timezone.utc)
        rows = [self.preset(key, level_touch_count=3, level_sequence=6, level_side=0,
                            level_refreshed_at_utc="2026-12-29T23:00:00Z")
                for key in self.module["LEVEL_KEYS"]]
        self.module["save_alerts"](rows)
        def fetch(symbol, frame, count, **kwargs):
            self.assertEqual((symbol, count), ("EUR_USD", 3))
            return [{"complete": True, "high": 1.24 if frame == "D" else 1.10, "low": 1.04},
                    {"complete": False, "high": 9, "low": 0.01}]
        with patch.dict(refresh.__globals__, {"fetch_candles": fetch}):
            refresh(at.replace(hour=22, minute=59))
            self.assertEqual(self.module["load_alerts"](), rows)
        with patch.object(requests, "get", side_effect=requests.Timeout):
            refresh(at)
        pending = self.module["load_alerts"]()
        self.assertTrue(all(r["price"] == 1.1 and r["level_refresh_pending"] for r in pending))
        with patch.dict(refresh.__globals__, {"fetch_candles": fetch}):
            refresh(at)
        reset = self.module["load_alerts"]()
        self.assertEqual([a["price"] for a in reset], [1.24, 1.04, 1.1, 1.04])
        self.assertTrue(all(a["level_touch_count"] == 0 and a["level_sequence"] == 6 for a in reset))
        self.assertTrue(all("level_refresh_pending" not in a for a in reset))
        self.assertNotIn("level_side", reset[0])
        self.assertFalse(self.module["level_touch"](1.1, reset[2]))
        with patch.dict(refresh.__globals__, {"fetch_candles": self.fail}):
            refresh(at.replace(minute=5))
        self.assertEqual(self.module["load_alerts"](), reset)

    def test_overdue_level_ignores_stale_ticks_and_refresh_respects_concurrent_pause(self):
        refresh = self.module["refresh_due_levels"]
        row = self.preset(level_refreshed_at_utc="2001-01-01T00:00:00Z")
        self.module["save_alerts"]([row])
        with patch.object(requests, "post") as telegram:
            self.module["handle_price_update"]("EUR_USD", 1.1)
            telegram.assert_not_called()
        def fetch(*args, **kwargs):
            self.module["save_alerts"]([dict(row, active=False, status="paused")])
            return [{"complete": True, "high": 1.24, "low": 1.04}]
        with patch.dict(refresh.__globals__, {"fetch_candles": fetch}):
            refresh(datetime.now(timezone.utc))
        self.assertEqual(self.module["load_alerts"](), [dict(row, active=False, status="paused")])

    def test_telegram_master_switch_applies_immediately_and_preserves_mac(self):
        deliver = self.module["deliver_alerts"]
        pipe = io.StringIO()
        setting = self.folder / "telegram-alerts.json"
        opt_in = {"notifications": {"telegram": True, "mac": True}, "sound": "bell"}
        opt_out = {"notifications": {"telegram": False}}
        batch = [(opt_in, "Fixture"), (opt_out, "Muted")]
        with patch.dict(deliver.__globals__, {"_notification_pipe": pipe}), \
             patch.object(requests, "post") as telegram:
            for value in ["false", "broken", '"true"']:
                setting.write_text(value)
                deliver(batch)
            telegram.assert_not_called()
            setting.write_text("true")
            deliver(batch)
            telegram.assert_called_once()
            self.assertEqual(telegram.call_args.kwargs["data"]["text"], "Fixture")
            setting.write_text("false")
            (self.folder / "telegram-bot-token.txt").unlink()
            with patch.dict(deliver.__globals__, {"mac_credential": self.fail}):
                deliver(batch)
            self.assertEqual(telegram.call_count, 1)
        self.assertEqual([json.loads(line)["sound"] for line in pipe.getvalue().splitlines()], ["bell"] * 5)
        self.assertTrue(opt_in["notifications"]["telegram"])

    def test_macbook_inherits_only_unset_mac_preferences(self):
        deliver = self.module["deliver_alerts"]
        routes = [
            ({"in_app": True}, "Legacy"),
            ({"in_app": False}, "Muted"),
            ({"in_app": True, "mac": False}, "Explicit off"),
            ({"in_app": False, "mac": True}, "Explicit on"),
            ({"in_app": True, "mac": True}, "Both"),
        ]
        batch = [({"notifications": prefs}, title) for prefs, title in routes]
        before = json.dumps(batch)
        for profile in ("MACBOOK", "DESKTOP"):
            pipe = io.StringIO()
            with patch.dict(os.environ, {"TRADEMIRROR_DEVICE": profile}), \
                 patch.dict(deliver.__globals__, {"_notification_pipe": pipe}), \
                 patch.object(requests, "post") as telegram:
                deliver(batch)
                telegram.assert_not_called()
            self.assertEqual([json.loads(line)["title"] for line in pipe.getvalue().splitlines()],
                             (["Legacy"] if profile == "MACBOOK" else []) + ["Explicit on", "Both"])
            self.assertEqual(json.dumps(batch), before)

    def test_native_route_is_opt_in_and_survives_telegram_outage(self):
        handle = self.module["handle_price_update"]
        pipe = io.StringIO()
        custom = self.fixture_alert("touches")
        enabled = dict(custom, id="on", notifications={"mac": True, "telegram": True})
        self.module["save_alerts"]([custom, enabled])
        with patch.dict(handle.__globals__, {"_notification_pipe": pipe}), \
             patch.object(requests, "post", side_effect=requests.Timeout) as telegram:
            handle("EUR_USD", 1.1)
            handle("EUR_USD", 1.1)
            self.assertEqual(telegram.call_count, 1)
        self.assertEqual(len(pipe.getvalue().splitlines()), 1)
        self.assertEqual(len(self.module["load_alert_log"]()), 2)

    def test_indicator_alerts_ignore_stale_candles_and_do_not_repeat(self):
        rsi = self.fixture_alert("rsi", rsiConfig={"timeframes": ["1H"], "condition": "hit_50"})
        macd = self.fixture_alert("rsi_macd_cross", rsiMacdConfig={"timeframes": ["1H"], "directionBias": "both"})
        stale = dict(rsi, id="stale", created_at_utc="2026-12-02T00:00:00Z")
        self.module["save_alerts"]([rsi, macd, stale])
        candles = [{"close": 1.1, "time": "2026-12-01T00:00:00.000000000Z"}] * 50
        evaluate = self.module["evaluate_rsi_and_macd_alerts"]
        with patch.object(requests.sessions.Session, "request", side_effect=AssertionError("Network disabled")), \
             patch.dict(evaluate.__globals__, {
                 "fetch_candles_cached": lambda *_: candles,
                 "compute_rsi_series": lambda *_: [55, 25],
                 "compute_macd_histogram": lambda *_: [-0.01, 0.01],
             }):
            evaluate()
            evaluate()
        self.assertEqual([a["status"] for a in self.module["load_alerts"]()],
                         ["triggered", "triggered", "watching"])
        self.assertEqual(len(self.module["load_alert_log"]()), 2)

    def test_reversal_detection_and_indicator_series(self):
        candles = [{"open": 1.2, "close": 1.1, "high": 1.22, "low": 1.08},
                   {"open": 1.05, "close": 1.25, "high": 1.27, "low": 1.03}]
        patterns = self.module["detect_candle_patterns"](candles)
        self.assertTrue(any(p["name"] == "Bullish Engulfing" and p["bias"] == "bullish" for p in patterns))
        closes = [1 + i / 1000 for i in range(120)]
        self.assertGreater(self.module["compute_rsi_series"](closes)[-1], 99)
        self.assertAlmostEqual(self.module["compute_macd_histogram"](closes)[-1], 0, places=4)
