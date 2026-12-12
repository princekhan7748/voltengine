"""Deterministic, template-based explanations for study/model violations."""

from __future__ import annotations

from collections import defaultdict

from voltengine.checks.model_check import check_model
from voltengine.checks.rules import evaluate_load_flow, evaluate_short_circuit

__all__ = ["explain_grid"]

_MAX_EXPLANATIONS = 25
_SEVERITY_RANK = {"critical": 0, "warning": 1, "info": 2}

_TEMPLATES = {
    "en": {
        "na": "n/a",
        "notes": {
            "sc_not_provided": "Breaker-duty explanations require a short-circuit run.",
            "truncated": "Truncated: showing first {shown} of {total} explanations ({hidden} omitted).",
        },
        "kinds": {
            "low_voltage": {
                "title": "Low voltage at {element}",
                "detail": "Voltage at {element} is {value} pu ({value_pct}) against a minimum limit of {limit} pu ({limit_pct}).",
                "causes": [
                    "Heavy load on a long feeder",
                    "Undersized cable with high impedance",
                    "Transformer tap set too low",
                    "Excessive reactive load",
                ],
                "actions": [
                    "Raise the transformer tap setting",
                    "Increase the cable size",
                    "Add shunt compensation (capacitor bank)",
                    "Shed or shift load to another feeder",
                ],
            },
            "high_voltage": {
                "title": "High voltage at {element}",
                "detail": "Voltage at {element} is {value} pu ({value_pct}) against a maximum limit of {limit} pu ({limit_pct}).",
                "causes": [
                    "Light load on a long feeder",
                    "Transformer tap set too high",
                    "Excessive capacitive reactive power or cable charging",
                    "Source voltage setpoint too high",
                ],
                "actions": [
                    "Lower the transformer tap setting",
                    "Add shunt reactor compensation",
                    "Switch in more load or curtail generation",
                    "Reduce the source voltage setpoint",
                ],
            },
            "thermal_overload": {
                "title": "Thermal overload at {element}",
                "detail": "{element} is loaded to {value}% against a limit of {limit}%.",
                "causes": [
                    "Load growth beyond the equipment rating",
                    "Cable or transformer undersized for the current",
                    "Parallel circuit out of service",
                ],
                "actions": [
                    "Upsize the cable or transformer",
                    "Add a parallel circuit",
                    "Transfer load to another feeder",
                    "Check the actual load against the design load",
                ],
            },
            "voltage_drop": {
                "title": "Excessive voltage drop at {element}",
                "detail": "Voltage drop at {element} is {value}% against a limit of {limit}%.",
                "causes": [
                    "Long LV run from the transformer or distribution board",
                    "Lighting or power load far from the distribution board",
                    "Undersized cable",
                ],
                "actions": [
                    "Move the distribution board closer to the load",
                    "Upsize the cable",
                    "Split the load across more circuits",
                ],
            },
            "breaker_duty": {
                "title": "Breaker duty at {element} is at or above its rating",
                "detail": "Fault current Ik'' at {element} is {value} kA against a breaker breaking rating of {limit} kA.",
                "causes": [
                    "Fault level above the breaker rating",
                    "Stiff source (low source impedance)",
                ],
                "actions": [
                    "Install a higher-rated breaker",
                    "Use a current-limiting device or reactor",
                    "Add a series reactor to limit fault current",
                ],
            },
            "peak_making": {
                "title": "Breaker making duty exceeded at {element}",
                "detail": "Peak fault current ip at {element} is {value} kA against a breaker making rating of {limit} kA.",
                "causes": [
                    "Peak fault current above the breaker making rating",
                    "Stiff source (low source impedance)",
                ],
                "actions": [
                    "Install a breaker with a higher making rating",
                    "Add a series reactor to limit fault current",
                    "Use current-limiting protection",
                ],
            },
            "non_convergence": {
                "title": "Load flow did not converge",
                "detail": "The load-flow calculation did not converge, so voltage and loading explanations cannot be relied on.",
                "causes": [
                    "Islanded section without a slack source",
                    "Bad voltage setpoints",
                    "Overloaded PV buses",
                ],
                "actions": [
                    "Run the model check and fix topology errors",
                    "Check islands and slack allocation",
                    "Reduce load for a starting case and re-solve",
                ],
            },
            "generic": {
                "title": "{rule}",
                "detail": "{message}",
                "causes": [
                    "A limit in the active standards pack was violated",
                ],
                "actions": [
                    "Inspect {element} and correct the data or loading, then re-run the study",
                ],
            },
        },
        "topology": {
            "default": {
                "title": "Model/topology problem at {element}",
                "detail": "{message}",
                "causes": ["Inconsistent or incomplete model data"],
                "actions": [
                    "Run the model check, correct the flagged element, and re-run the study",
                ],
            },
            "model_check.dangling_bus": {
                "title": "Dangling bus {element}",
                "detail": "Bus {element} has no in-service branch and no attached element connected to it.",
                "causes": [
                    "Bus added but not yet connected",
                    "Branch out of service or missing",
                ],
                "actions": ["Connect the bus to the network or remove it"],
            },
            "model_check.isolated_bus": {
                "title": "Isolated bus {element}",
                "detail": "Bus {element} has no path to an in-service source (external grid or slack generator).",
                "causes": [
                    "Islanded section without a slack source",
                    "Open switch or out-of-service branch breaks the path",
                ],
                "actions": [
                    "Provide a path to a source or close the open branch",
                    "Allocate a slack source to the island",
                ],
            },
            "model_check.no_source": {
                "title": "No in-service source for {element}",
                "detail": "The grid has no in-service external grid and no slack generator.",
                "causes": [
                    "External grid out of service",
                    "No slack generator allocated",
                ],
                "actions": [
                    "Bring a source into service",
                    "Allocate a slack generator",
                ],
            },
            "model_check.open_switch": {
                "title": "Open switch {element}",
                "detail": "Switch {element} is open and disconnects an in-service element.",
                "causes": [
                    "Breaker or disconnector intentionally open",
                    "Switch left open after maintenance",
                ],
                "actions": [
                    "Close the switch if the outage is not intended",
                    "Acknowledge the open switch if the isolation is intentional",
                ],
            },
            "model_check.islanded_generation": {
                "title": "Islanded generation at {element}",
                "detail": "Bus {element} has in-service generation but no path to an external grid or slack source, so it cannot regulate voltage or frequency.",
                "causes": [
                    "PV or generator island without a slack source",
                    "Broken path to the main source",
                ],
                "actions": [
                    "Provide a slack source or a path to the main grid",
                    "Take the islanded generation out of service until connected",
                ],
            },
            "model_check.dangling_switch_ref": {
                "title": "Switch with a dangling reference {element}",
                "detail": "Switch {element} references a missing bus or element: {message}",
                "causes": [
                    "Switch reference is wrong or stale",
                    "Target element was removed but the switch remains",
                ],
                "actions": ["Correct the switch reference or remove the switch"],
            },
            "model_check.missing_catalog_ref": {
                "title": "Missing catalog reference at {element}",
                "detail": "{message}",
                "causes": ["Equipment added without a catalog_ref"],
                "actions": ["Assign a catalog_ref to the flagged equipment"],
            },
        },
    },
    "bn": {
        "na": "প্রযোজ্য নয়",
        "notes": {
            "sc_not_provided": "ব্রেকার-ডিউটি ব্যাখ্যার জন্য শর্ট-সার্কিট রান প্রয়োজন।",
            "truncated": "সংক্ষিপ্ত করা হয়েছে: মোট {total}টি ব্যাখ্যার মধ্যে প্রথম {shown}টি দেখানো হয়েছে ({hidden}টি বাদ দেওয়া হয়েছে)।",
        },
        "kinds": {
            "low_voltage": {
                "title": "{element} এ নিম্ন ভোল্টেজ",
                "detail": "{element} এ ভোল্টেজ {value} pu ({value_pct}) — ন্যূনতম সীমা {limit} pu ({limit_pct}) এর নিচে।",
                "causes": [
                    "লম্বা ফিডারে ভারী লোড",
                    "উচ্চ ইম্পিড্যান্সের ছোট আকারের কেবল",
                    "ট্রান্সফরমারের ট্যাপ অত্যধিক কম সেট করা",
                    "অতিরিক্ত রিঅ্যাক্টিভ লোড",
                ],
                "actions": [
                    "ট্রান্সফরমারের ট্যাপ বাড়ান",
                    "কেবলের আকার বাড়ান",
                    "শান্ট কম্পেনসেশন (ক্যাপাসিটর ব্যাংক) যোগ করুন",
                    "লোড কমান বা অন্য ফিডারে সরান",
                ],
            },
            "high_voltage": {
                "title": "{element} এ উচ্চ ভোল্টেজ",
                "detail": "{element} এ ভোল্টেজ {value} pu ({value_pct}) — সর্বোচ্চ সীমা {limit} pu ({limit_pct}) এর উপরে।",
                "causes": [
                    "লম্বা ফিডারে হালকা লোড",
                    "ট্রান্সফরমারের ট্যাপ অত্যধিক বেশি সেট করা",
                    "অতিরিক্ত ক্যাপাসিটিভ রিঅ্যাক্টিভ পাওয়ার বা কেবল চার্জিং",
                    "উৎসের ভোল্টেজ সেটপয়েন্ট অত্যধিক বেশি",
                ],
                "actions": [
                    "ট্রান্সফরমারের ট্যাপ কমান",
                    "শান্ট রিঅ্যাক্টর কম্পেনসেশন যোগ করুন",
                    "বেশি লোড চালু করুন বা জেনারেশন কমান",
                    "উৎসের ভোল্টেজ সেটপয়েন্ট কমান",
                ],
            },
            "thermal_overload": {
                "title": "{element} এ তাপীয় অতিরিক্ত লোড",
                "detail": "{element} এর লোডিং {value}% — সীমা {limit}% এর উপরে।",
                "causes": [
                    "সরঞ্জামের রেটিংয়ের বাইরে লোড বৃদ্ধি",
                    "কারেন্টের তুলনায় কেবল বা ট্রান্সফরমারের আকার ছোট",
                    "সমান্তরাল সার্কিট সার্ভিসের বাইরে",
                ],
                "actions": [
                    "কেবল বা ট্রান্সফরমারের আকার বাড়ান",
                    "সমান্তরাল সার্কিট যোগ করুন",
                    "লোড অন্য ফিডারে স্থানান্তর করুন",
                    "প্রকৃত লোড নকশা লোডের সঙ্গে মিলিয়ে দেখুন",
                ],
            },
            "voltage_drop": {
                "title": "{element} এ অতিরিক্ত ভোল্টেজ ড্রপ",
                "detail": "{element} এ ভোল্টেজ ড্রপ {value}% — সীমা {limit}% এর উপরে।",
                "causes": [
                    "ট্রান্সফরমার বা ডিস্ট্রিবিউশন বোর্ড থেকে লম্বা LV রান",
                    "ডিস্ট্রিবিউশন বোর্ড থেকে দূরে লাইটিং বা পাওয়ার লোড",
                    "ছোট আকারের কেবল",
                ],
                "actions": [
                    "ডিস্ট্রিবিউশন বোর্ড লোডের কাছাকাছি সরান",
                    "কেবলের আকার বাড়ান",
                    "লোড একাধিক সার্কিটে ভাগ করুন",
                ],
            },
            "breaker_duty": {
                "title": "{element} ব্রেকারের ডিউটি রেটিংয়ে পৌঁছেছে বা ছাড়িয়েছে",
                "detail": "{element} এ ফল্ট কারেন্ট Ik'' {value} kA — ব্রেকারের ব্রেকিং রেটিং {limit} kA।",
                "causes": [
                    "ব্রেকার রেটিংয়ের উপরে ফল্ট লেভেল",
                    "কঠিন উৎস (কম উৎস ইম্পিড্যান্স)",
                ],
                "actions": [
                    "উচ্চতর রেটিংয়ের ব্রেকার বসান",
                    "কারেন্ট-লিমিটিং ডিভাইস বা রিঅ্যাক্টর ব্যবহার করুন",
                    "ফল্ট কারেন্ট সীমিত করতে সিরিজ রিঅ্যাক্টর যোগ করুন",
                ],
            },
            "peak_making": {
                "title": "{element} ব্রেকারের মেকিং রেটিং ছাড়িয়েছে",
                "detail": "{element} এ পিক ফল্ট কারেন্ট ip {value} kA — ব্রেকারের মেকিং রেটিং {limit} kA।",
                "causes": [
                    "ব্রেকার রেটিংয়ের উপরে পিক ফল্ট কারেন্ট",
                    "কঠিন উৎস (কম উৎস ইম্পিড্যান্স)",
                ],
                "actions": [
                    "উচ্চতর মেকিং রেটিংয়ের ব্রেকার বসান",
                    "ফল্ট কারেন্ট সীমিত করতে সিরিজ রিঅ্যাক্টর যোগ করুন",
                    "কারেন্ট-লিমিটিং সুরক্ষা ব্যবহার করুন",
                ],
            },
            "non_convergence": {
                "title": "লোড ফ্লো কনভার্জ হয়নি",
                "detail": "লোড-ফ্লো হিসাব কনভার্জ হয়নি, তাই ভোল্টেজ ও লোডিংয়ের ব্যাখ্যার ওপর নির্ভর করা যাবে না।",
                "causes": [
                    "স্ল্যাক উৎস ছাড়া বিচ্ছিন্ন অংশ",
                    "ভুল ভোল্টেজ সেটপয়েন্ট",
                    "অতিরিক্ত লোডযুক্ত PV বাস",
                ],
                "actions": [
                    "মডেল চেক চালান এবং টপোলজির ত্রুটি ঠিক করুন",
                    "দ্বীপ ও স্ল্যাক বরাদ্দ পরীক্ষা করুন",
                    "শুরুর কেসের জন্য লোড কমিয়ে আবার সলভ করুন",
                ],
            },
            "generic": {
                "title": "{rule}",
                "detail": "{message}",
                "causes": [
                    "সক্রিয় স্ট্যান্ডার্ড প্যাকের একটি সীমা লঙ্ঘিত হয়েছে",
                ],
                "actions": [
                    "{element} পরীক্ষা করে ডেটা বা লোড ঠিক করুন, তারপর স্টাডি আবার চালান",
                ],
            },
        },
        "topology": {
            "default": {
                "title": "{element} এ মডেল/টপোলজি সমস্যা",
                "detail": "{message}",
                "causes": ["অসঙ্গত বা অসম্পূর্ণ মডেল ডেটা"],
                "actions": [
                    "মডেল চেক চালান, চিহ্নিত উপাদান ঠিক করুন এবং স্টাডি আবার চালান",
                ],
            },
            "model_check.dangling_bus": {
                "title": "অসংযুক্ত বাস {element}",
                "detail": "বাস {element} এ কোনো সার্ভিসে থাকা ব্রাঞ্চ বা সংযুক্ত উপাদান নেই।",
                "causes": [
                    "বাস যোগ করা হয়েছে কিন্তু সংযোগ দেওয়া হয়নি",
                    "ব্রাঞ্চ সার্ভিসের বাইরে বা অনুপস্থিত",
                ],
                "actions": ["বাসটি নেটওয়ার্কের সঙ্গে সংযোগ করুন অথবা মুছে ফেলুন"],
            },
            "model_check.isolated_bus": {
                "title": "বিচ্ছিন্ন বাস {element}",
                "detail": "বাস {element} এর কোনো সার্ভিসে থাকা উৎসের (বাহ্যিক গ্রিড বা স্ল্যাক জেনারেটর) সঙ্গে পথ নেই।",
                "causes": [
                    "স্ল্যাক উৎস ছাড়া বিচ্ছিন্ন অংশ",
                    "খোলা সুইচ বা সার্ভিসের বাইরে থাকা ব্রাঞ্চ পথ বন্ধ করেছে",
                ],
                "actions": [
                    "উৎস পর্যন্ত পথ তৈরি করুন অথবা খোলা ব্রাঞ্চ বন্ধ করুন",
                    "দ্বীপে স্ল্যাক উৎস বরাদ্দ করুন",
                ],
            },
            "model_check.no_source": {
                "title": "{element} এর জন্য কোনো সার্ভিসে থাকা উৎস নেই",
                "detail": "গ্রিডে কোনো সার্ভিসে থাকা বাহ্যিক গ্রিড এবং কোনো স্ল্যাক জেনারেটর নেই।",
                "causes": [
                    "বাহ্যিক গ্রিড সার্ভিসের বাইরে",
                    "কোনো স্ল্যাক জেনারেটর বরাদ্দ করা হয়নি",
                ],
                "actions": [
                    "একটি উৎস সার্ভিসে আনুন",
                    "স্ল্যাক জেনারেটর বরাদ্দ করুন",
                ],
            },
            "model_check.open_switch": {
                "title": "খোলা সুইচ {element}",
                "detail": "সুইচ {element} খোলা এবং একটি সার্ভিসে থাকা উপাদান বিচ্ছিন্ন করেছে।",
                "causes": [
                    "ব্রেকার বা ডিসকানেক্টর ইচ্ছাকৃতভাবে খোলা",
                    "রক্ষণাবেক্ষণের পর সুইচ খোলা রয়ে গেছে",
                ],
                "actions": [
                    "আউটেজ অনিচ্ছাকৃত হলে সুইচ বন্ধ করুন",
                    "বিচ্ছিন্নকরণ ইচ্ছাকৃত হলে খোলা সুইচটি স্বীকার করুন",
                ],
            },
            "model_check.islanded_generation": {
                "title": "{element} এ বিচ্ছিন্ন জেনারেশন",
                "detail": "বাস {element} এ সার্ভিসে থাকা জেনারেশন আছে কিন্তু বাহ্যিক গ্রিড বা স্ল্যাক উৎসের সঙ্গে পথ নেই, তাই এটি ভোল্টেজ বা ফ্রিকোয়েন্সি নিয়ন্ত্রণ করতে পারবে না।",
                "causes": [
                    "স্ল্যাক উৎস ছাড়া PV বা জেনারেটর দ্বীপ",
                    "মূল উৎস পর্যন্ত পথ ভেঙে গেছে",
                ],
                "actions": [
                    "স্ল্যাক উৎস বা মূল গ্রিড পর্যন্ত পথ দিন",
                    "সংযোগ না হওয়া পর্যন্ত বিচ্ছিন্ন জেনারেশন সার্ভিস থেকে নিন",
                ],
            },
            "model_check.dangling_switch_ref": {
                "title": "ভুল রেফারেন্সযুক্ত সুইচ {element}",
                "detail": "সুইচ {element} একটি অনুপস্থিত বাস বা উপাদান নির্দেশ করছে: {message}",
                "causes": [
                    "সুইচ রেফারেন্স ভুল বা পুরনো",
                    "উপাদান মুছে ফেলা হয়েছে কিন্তু সুইচ রয়ে গেছে",
                ],
                "actions": ["সুইচ রেফারেন্স ঠিক করুন অথবা সুইচটি মুছুন"],
            },
            "model_check.missing_catalog_ref": {
                "title": "{element} এ ক্যাটালগ রেফারেন্স নেই",
                "detail": "{message}",
                "causes": ["সরঞ্জাম catalog_ref ছাড়া যোগ করা হয়েছে"],
                "actions": ["চিহ্নিত সরঞ্জামে catalog_ref বরাদ্দ করুন"],
            },
        },
    },
}


def _is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _numeric(value):
    return float(value) if _is_number(value) else None


def _format_number(value, decimals: int, na: str) -> str:
    if not _is_number(value):
        return na
    return f"{float(value):.{decimals}f}"


def _format_generic(value, na: str) -> str:
    if not _is_number(value):
        return na
    text = f"{float(value):.3f}"
    if "." in text:
        text = text.rstrip("0").rstrip(".")
    return text if text not in ("", "-0") else "0"


def _safe_format(text: str, context: dict) -> str:
    try:
        return text.format_map(defaultdict(str, context))
    except Exception:
        return text


def _classify(violation) -> str:
    rule = str(getattr(violation, "rule", "") or "")
    if rule == "load_flow.bus_voltage_pu":
        value = _numeric(getattr(violation, "value", None))
        limit = _numeric(getattr(violation, "limit", None))
        if value is not None and limit is not None and value > limit:
            return "high_voltage"
        return "low_voltage"
    if rule == "load_flow.thermal_loading_percent":
        return "thermal_overload"
    if rule == "load_flow.voltage_drop_percent":
        return "voltage_drop"
    if rule == "short_circuit.breaker_duty":
        return "breaker_duty"
    if rule == "short_circuit.peak_making":
        return "peak_making"
    if rule.startswith("model_check."):
        return "topology"
    return "generic"


def _formatted_values(kind: str, value, limit, na: str) -> tuple[str, str, str, str]:
    numeric_value = _numeric(value)
    numeric_limit = _numeric(limit)
    if kind in ("low_voltage", "high_voltage"):
        value_text = _format_number(numeric_value, 3, na)
        limit_text = _format_number(numeric_limit, 3, na)
        value_pct = (
            f"{numeric_value * 100.0:.1f}%" if numeric_value is not None else na
        )
        limit_pct = (
            f"{numeric_limit * 100.0:.1f}%" if numeric_limit is not None else na
        )
        return value_text, limit_text, value_pct, limit_pct
    if kind in ("thermal_overload", "voltage_drop"):
        return (
            _format_number(numeric_value, 1, na),
            _format_number(numeric_limit, 1, na),
            na,
            na,
        )
    if kind in ("breaker_duty", "peak_making"):
        return (
            _format_number(numeric_value, 2, na),
            _format_number(numeric_limit, 2, na),
            na,
            na,
        )
    return (
        _format_generic(numeric_value, na),
        _format_generic(numeric_limit, na),
        na,
        na,
    )


def _build_explanation(kind: str, violation, templates: dict) -> dict:
    element = str(getattr(violation, "element", "") or "")
    rule = str(getattr(violation, "rule", "") or "")
    message = str(getattr(violation, "message", "") or "")
    severity = str(getattr(violation, "severity", "info") or "info")
    if severity not in _SEVERITY_RANK:
        severity = "info"
    value = _numeric(getattr(violation, "value", None))
    limit = _numeric(getattr(violation, "limit", None))

    if kind == "topology":
        template = templates["topology"].get(
            rule, templates["topology"]["default"]
        )
    elif kind == "generic":
        template = templates["kinds"]["generic"]
    else:
        template = templates["kinds"][kind]

    na = templates["na"]
    value_text, limit_text, value_pct, limit_pct = _formatted_values(
        kind, value, limit, na
    )
    context = {
        "element": element,
        "rule": rule,
        "message": message,
        "value": value_text,
        "limit": limit_text,
        "value_pct": value_pct,
        "limit_pct": limit_pct,
    }
    title = _safe_format(str(template["title"]), context)
    if kind == "generic":
        title = rule or title
    return {
        "element": element,
        "kind": kind,
        "severity": severity,
        "title": title,
        "detail": _safe_format(str(template["detail"]), context),
        "likely_causes": [
            _safe_format(str(item), context) for item in template["causes"]
        ],
        "suggested_actions": [
            _safe_format(str(item), context) for item in template["actions"]
        ],
        "value": value,
        "limit": limit,
    }


def _non_convergence_explanation(grid, templates: dict) -> dict:
    element = str(getattr(grid, "id", "") or "grid")
    template = templates["kinds"]["non_convergence"]
    context = {
        "element": element,
        "rule": "",
        "message": "",
        "value": templates["na"],
        "limit": templates["na"],
        "value_pct": templates["na"],
        "limit_pct": templates["na"],
    }
    return {
        "element": element,
        "kind": "non_convergence",
        "severity": "critical",
        "title": _safe_format(str(template["title"]), context),
        "detail": _safe_format(str(template["detail"]), context),
        "likely_causes": [
            _safe_format(str(item), context) for item in template["causes"]
        ],
        "suggested_actions": [
            _safe_format(str(item), context) for item in template["actions"]
        ],
        "value": None,
        "limit": None,
    }


def _headline(counts: dict, lang: str) -> str:
    total = counts["total"]
    critical = counts["critical"]
    warning = counts["warning"]
    info = counts["info"]
    if lang == "bn":
        if total == 0:
            return "কোনো সমস্যা পাওয়া যায়নি (0 গুরুতর, 0 সতর্কতা, 0 তথ্য) — সব পরীক্ষায় উত্তীর্ণ হয়েছে।"
        info_part = f", {info}টি তথ্য" if info else ""
        return (
            f"{total}টি সমস্যার দিকে মনোযোগ দিন "
            f"({critical}টি গুরুতর, {warning}টি সতর্কতা{info_part})।"
        )
    if total == 0:
        return "No issues found (0 critical, 0 warnings, 0 info) — all checks passed."
    info_part = f", {info} info" if info else ""
    issue_word = "issue" if total == 1 else "issues"
    warning_word = "warning" if warning == 1 else "warnings"
    return (
        f"{total} {issue_word} need attention "
        f"({critical} critical, {warning} {warning_word}{info_part})."
    )


def _stored_violations(results) -> list:
    stored = getattr(results, "violations", None)
    return list(stored) if isinstance(stored, (list, tuple)) else []


def explain_grid(grid, *, lf=None, sc=None, rules=None, lang="en") -> dict:
    if lang not in ("en", "bn"):
        raise ValueError(f"unsupported language: {lang!r} (expected 'en' or 'bn')")
    templates = _TEMPLATES[lang]
    notes: list[str] = []
    effective_rules = rules if isinstance(rules, dict) else {}

    if lf is None:
        try:
            from voltengine.solvers.studies import run_load_flow

            lf = run_load_flow(grid, rules=rules)
        except Exception:
            lf = None

    converged = bool(getattr(lf, "converged", False)) if lf is not None else False

    violations = []
    if lf is not None:
        try:
            evaluated = evaluate_load_flow(grid, lf, effective_rules)
        except Exception:
            violations.extend(_stored_violations(lf))
        else:
            violations.extend(evaluated)
            if not effective_rules:
                violations.extend(_stored_violations(lf))
    if sc is not None:
        try:
            evaluated_sc = evaluate_short_circuit(grid, sc, effective_rules)
        except Exception:
            violations.extend(_stored_violations(sc))
        else:
            violations.extend(evaluated_sc)
            if not effective_rules:
                violations.extend(_stored_violations(sc))
    else:
        notes.append(templates["notes"]["sc_not_provided"])
    try:
        violations.extend(check_model(grid))
    except Exception:
        pass

    raw_explanations = [
        _build_explanation(_classify(violation), violation, templates)
        for violation in violations
    ]
    if not converged:
        raw_explanations.append(_non_convergence_explanation(grid, templates))

    deduped: dict[tuple[str, str], dict] = {}
    for explanation in raw_explanations:
        key = (explanation["kind"], explanation["element"])
        existing = deduped.get(key)
        if existing is None:
            deduped[key] = explanation
            continue
        new_rank = _SEVERITY_RANK.get(explanation["severity"], 3)
        existing_rank = _SEVERITY_RANK.get(existing["severity"], 3)
        if new_rank < existing_rank:
            deduped[key] = explanation

    explanations = sorted(
        deduped.values(),
        key=lambda item: (
            _SEVERITY_RANK.get(item["severity"], 3),
            item["element"],
            item["kind"],
        ),
    )
    total_before_cap = len(explanations)
    if total_before_cap > _MAX_EXPLANATIONS:
        explanations = explanations[:_MAX_EXPLANATIONS]
        notes.append(
            _safe_format(
                templates["notes"]["truncated"],
                {
                    "total": str(total_before_cap),
                    "shown": str(_MAX_EXPLANATIONS),
                    "hidden": str(total_before_cap - _MAX_EXPLANATIONS),
                },
            )
        )

    counts = {
        "critical": sum(1 for item in explanations if item["severity"] == "critical"),
        "warning": sum(1 for item in explanations if item["severity"] == "warning"),
        "info": sum(1 for item in explanations if item["severity"] == "info"),
        "total": len(explanations),
    }
    return {
        "lang": lang,
        "converged": converged,
        "headline": _headline(counts, lang),
        "counts": counts,
        "explanations": explanations,
        "notes": notes,
    }
