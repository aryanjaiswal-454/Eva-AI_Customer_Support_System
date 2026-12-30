"""Offline checks for evaluation data and deterministic support safeguards."""
from evals.run_evals import evaluate_approval_pause, load_cases
from app.services.guardrails import validate
import app.agents.workflow as workflow


def test_evaluation_set_covers_requested_categories():
    cases = load_cases()
    categories = {case['category'] for case in cases['routing']}
    assert {
        'order_lookup',
        'refund',
        'policy',
        'greeting',
        'unsupported',
        'ambiguous_ids',
        'invalid_order_id',
    } <= categories
    assert cases['prompt_injection']
    assert cases['grounding']


def test_prompt_injection_examples_are_blocked_without_bedrock():
    for case in load_cases()['prompt_injection']:
        try:
            validate(case['question'])
        except ValueError:
            continue
        raise AssertionError(f"Expected guardrail block for {case['id']}")


def test_undelivered_refund_enters_human_review_pause():
    result = evaluate_approval_pause()
    assert result['passed'], result


def test_refund_without_order_id_stays_on_refund_route(monkeypatch):
    class FakeModel:
        def bind_tools(self, *args, **kwargs):
            return self

        def invoke(self, messages):
            return type('Result', (), {'tool_calls': [
                {'name': 'request_refund_review', 'args': {}}
            ]})()

    monkeypatch.setattr(workflow, 'supervisor_model', FakeModel)
    assert workflow.choose_route('I want to request a refund.') == ('refund', '')


def test_multiple_order_lookup_calls_become_ambiguous_order(monkeypatch):
    class FakeModel:
        def bind_tools(self, *args, **kwargs):
            return self

        def invoke(self, messages):
            return type('Result', (), {'tool_calls': [
                {'name': 'lookup_order', 'args': {'order_id': 'ORD-1002'}},
                {'name': 'lookup_order', 'args': {'order_id': 'ORD-1003'}},
            ]})()

    monkeypatch.setattr(workflow, 'supervisor_model', FakeModel)
    assert workflow.choose_route('Check ORD-1002 and ORD-1003.') == ('ambiguous_order', '')


def test_multiple_refund_calls_become_ambiguous_refund(monkeypatch):
    class FakeModel:
        def bind_tools(self, *args, **kwargs):
            return self

        def invoke(self, messages):
            return type('Result', (), {'tool_calls': [
                {'name': 'request_refund_review', 'args': {'order_id': 'ORD-1002'}},
                {'name': 'request_refund_review', 'args': {'order_id': 'ORD-1003'}},
            ]})()

    monkeypatch.setattr(workflow, 'supervisor_model', FakeModel)
    assert workflow.choose_route('Refund ORD-1002 and ORD-1003.') == ('ambiguous_refund', '')
