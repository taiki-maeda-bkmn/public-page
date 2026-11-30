import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest import mock

from tests.test_research_pipeline import (
    CHECKED_AT, FakeAnalyzer, config, entry, listing_html, pipeline,
)
from tests.test_research_publication import completed_report, publication


jev = pipeline.research_jev
IDS = ("2608.10001", "2608.10002", "2608.10003")


def answer(rates, execution, practical):
    return {"scores": {"rates": rates, "execution": execution, "practical": practical},
            "usage": {"input_tokens": 250, "output_tokens": 3}}


class ProductionTriageTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.analyzer = FakeAnalyzer()
        self.env = mock.patch.dict(os.environ, {"TYPESAFE_API_KEY": "test"})
        self.env.start()
        self.addCleanup(self.env.stop)

    def run_batch(self, ids=IDS, provider="jev"):
        return pipeline.run_daily(
            config(screening_provider=provider),
            state_path=self.root / "state.json", output_dir=self.root / "daily",
            checked_at=CHECKED_AT, list_fetcher=lambda _: listing_html(new=ids),
            metadata_fetcher=lambda keys: {key: entry(key) for key in keys},
            analyzer=self.analyzer, sleep_fn=lambda _: None,
        )

    def test_only_clearly_negative_papers_skip_bilingual_screen(self):
        predictions = [answer(.09, 0, .099), answer(.01, .10, .01), answer(0, 0, .92)]
        with mock.patch.object(jev, "ask", side_effect=predictions) as ask:
            report = self.run_batch()
        self.assertEqual(ask.call_count, 3)
        self.assertEqual(self.analyzer.screened, list(IDS[1:]))
        self.assertEqual(self.analyzer.pdfs, list(IDS[1:]))
        self.assertEqual([p["metadata"]["arxivId"] for p in report["papers"]], [k + "v1" for k in IDS[1:]])
        for paper in report["papers"]:
            self.assertTrue(paper["finalAnalysis"]["english"]["summary"])
            self.assertEqual(paper["usage"][0]["paperIds"], [paper["metadata"]["arxivId"]])
        self.assertEqual(len(report["usage"]), 3)
        pipeline.research_usage.validate(report["usage"])
        for call in report["usage"]:
            self.assertEqual((call["stage"], call["model"], call["totalTokens"]), ("triage", jev.MODEL, 253))
            self.assertEqual(call["estimatedCostUsd"], .0000105)

    def test_jev_outage_continues_batch_without_guessing_usage(self):
        log = io.StringIO()
        with mock.patch.object(jev, "ask", side_effect=OSError("private response text")) as ask, redirect_stderr(log):
            report = self.run_batch()
        self.assertEqual(ask.call_count, 1)
        self.assertEqual(self.analyzer.screened, list(IDS))
        self.assertNotIn("private response text", log.getvalue())
        call, = report["usage"]
        self.assertEqual(call["outcome"], "unconfirmed")
        self.assertIsNone(call["estimatedCostUsd"])
        self.assertIsNone(call["totalTokens"])

    def test_missing_key_falls_back_without_post_or_usage_record(self):
        del os.environ["TYPESAFE_API_KEY"]
        with mock.patch.object(jev, "ask") as ask:
            report = self.run_batch()
        ask.assert_not_called()
        self.assertEqual(self.analyzer.screened, list(IDS))
        self.assertFalse(report.get("usage"))

    def test_resume_after_luna_failure_reuses_jev_decision_and_usage(self):
        with mock.patch.object(jev, "ask", return_value=answer(.1, .1, .9)) as ask:
            with mock.patch.object(self.analyzer, "analyze_abstract", side_effect=pipeline.UpdaterOfflineError("offline")):
                pending = self.run_batch(IDS[:1])
            report = self.run_batch(IDS[:1])
        self.assertEqual(pending["status"], pipeline.UPDATER_OFFLINE)
        self.assertEqual(report["status"], pipeline.UPDATE_CONFIRMED)
        self.assertEqual(ask.call_count, 1)
        self.assertEqual(report["usage"], pending["usage"])

    def test_resume_after_interrupted_jev_request_falls_back_once(self):
        with mock.patch.object(jev, "ask", side_effect=KeyboardInterrupt) as ask:
            with self.assertRaises(KeyboardInterrupt):
                self.run_batch(IDS[:1])
            report = self.run_batch(IDS[:1])
        self.assertEqual(ask.call_count, 1)
        self.assertEqual(self.analyzer.screened, list(IDS[:1]))
        self.assertEqual(report["usage"][0]["outcome"], "unconfirmed")

    def test_completed_legacy_batch_does_not_send_papers_to_jev(self):
        previous = self.run_batch(provider="luna")
        with mock.patch.object(jev, "ask") as ask:
            self.run_batch()
        ask.assert_not_called()
        self.assertEqual(previous["status"], pipeline.UPDATE_CONFIRMED)
        self.assertEqual(self.analyzer.screened, list(IDS))

    def test_invalid_probabilities_usage_or_model_cannot_exclude_a_paper(self):
        raw = {"model": jev.MODEL, "answers": {k: {"type": "noul", "noul": .01} for k in jev.QUESTIONS},
               "usage": {"input_tokens": 45, "output_tokens": 3}}
        self.assertTrue(jev.should_exclude(jev.parse_answer(raw)["scores"]))
        for altered in [
            {"model": "other"},
            {"usage": {"input_tokens": True, "output_tokens": 0}},
            {"answers": {**raw["answers"], "rates": {"type": "noul", "noul": float("nan")}}},
        ]:
            with self.subTest(altered=altered), self.assertRaises(ValueError):
                jev.parse_answer({**raw, **altered})

    def test_daily_source_credits_confirmed_providers(self):
        report = completed_report()
        paper_id = report["papers"][0]["metadata"]["arxivId"]
        triage = jev.usage_record(paper_id, answer(.9, .1, 0))
        screen = {**triage, "stage": "screen", "model": "gpt-6-luna", "requestedModel": "gpt-6-luna", "effort": "low"}
        for usage, expected in [
            ([], publication.SOURCE_LABEL),
            ([jev.usage_record(paper_id, None), screen], publication.SOURCE_LABEL),
            ([triage], "TypeSafe Jev"),
            ([triage, screen], "TypeSafe Jev + OpenAI Responses API"),
        ]:
            report["usage"] = usage
            with self.subTest(expected=expected):
                self.assertEqual(publication.adapt_research_report(report).source_edition["sourceLabel"], expected)

    def test_excluded_checkpoint_requires_valid_below_cutoff_evidence(self):
        with mock.patch.object(jev, "ask", return_value=answer(.01, 0, 0)):
            report = self.run_batch(IDS[:1])
        self.assertEqual(report["status"], pipeline.NO_RELEVANT_PAPERS)
        self.assertFalse(self.analyzer.screened)
        checkpoint = json.loads(next((self.root / "checkpoints").glob("*.json")).read_text(encoding="utf-8"))
        result = checkpoint["results"][IDS[0]]
        self.assertEqual(result["status"], "jev_excluded")
        result["jevScores"]["rates"] = .10
        with self.assertRaisesRegex(pipeline.StateError, "triage is inconsistent"):
            pipeline._validate_checkpoint(checkpoint, target=CHECKED_AT.date(), fingerprint=checkpoint["fingerprint"],
                                          candidate_keys=IDS[:1])
