"""H22: the tests are grouped by package, and runtime/AGENTS.md keeps the runtime rules.

A folder under tests/ without an __init__.py is skipped by unittest discovery
without a word, so a test moved there would silently stop running.
"""
import os
import unittest

TESTS = os.path.dirname(os.path.abspath(__file__))
RUNTIME = os.path.dirname(TESTS)


def layout_problems(tests, runtime):
    """Return one line per layout rule broken under `tests`."""
    problems = []
    me = os.path.basename(__file__)
    for name in sorted(os.listdir(tests)):
        path = os.path.join(tests, name)
        if os.path.isfile(path):
            if name.startswith("test_") and name.endswith(".py") and name != me:
                problems.append(f"{name}: move it into tests/<package>/")
            continue
        if name == "__pycache__":
            continue
        if not os.path.isfile(os.path.join(path, "__init__.py")):
            problems.append(f"{name}/: no __init__.py, so discovery skips it")
        if name != "gpu" and not os.path.isfile(os.path.join(runtime, name, "__init__.py")):
            problems.append(f"{name}/: no package runtime/{name}/")
    return problems


def write(path, text=""):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


class LayoutTest(unittest.TestCase):
    def test_tests_are_grouped_by_package(self):
        self.assertEqual(layout_problems(TESTS, RUNTIME), [])

    def test_every_package_folder_holds_tests(self):
        folders = [n for n in os.listdir(TESTS) if os.path.isdir(os.path.join(TESTS, n)) and n != "__pycache__"]
        self.assertGreaterEqual(len(folders), 7)
        for name in folders:
            files = [f for f in os.listdir(os.path.join(TESTS, name)) if f.startswith("test_") and f.endswith(".py")]
            self.assertTrue(files, name)

    def test_check_reports_each_broken_rule(self):
        import tempfile
        with tempfile.TemporaryDirectory() as root:
            runtime, tests = os.path.join(root, "runtime"), os.path.join(root, "runtime", "tests")
            write(os.path.join(runtime, "latent_hub", "__init__.py"))
            write(os.path.join(tests, "__init__.py"))
            write(os.path.join(tests, "helpers.py"))
            write(os.path.join(tests, "latent_hub", "__init__.py"))
            write(os.path.join(tests, "latent_hub", "test_hub.py"))
            write(os.path.join(tests, "gpu", "__init__.py"))
            self.assertEqual(layout_problems(tests, runtime), [])
            write(os.path.join(tests, "test_flat.py"))
            write(os.path.join(tests, "latent_hub_extra", "test_x.py"))
            os.remove(os.path.join(tests, "gpu", "__init__.py"))
            self.assertEqual(layout_problems(tests, runtime), [
                "gpu/: no __init__.py, so discovery skips it",
                "latent_hub_extra/: no __init__.py, so discovery skips it",
                "latent_hub_extra/: no package runtime/latent_hub_extra/",
                "test_flat.py: move it into tests/<package>/",
            ])


class RuntimeAgentsTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        with open(os.path.join(RUNTIME, "AGENTS.md"), encoding="utf-8") as handle:
            cls.text = handle.read()

    def test_short_and_points_to_the_root_rules(self):
        self.assertLessEqual(len(self.text.splitlines()), 40)
        self.assertIn("](../AGENTS.md)", self.text)

    def test_states_the_runtime_rules(self):
        for phrase in (
            "python -m unittest discover -s tests -t .",
            "standard library only",
            "torch and transformers are optional",
            "skips with a reason",
            "mkdir ~/.context-ledger-gpu.lock",
            "`owner`",
            "~/.context-ledger-gpu.queue/",
            "including on failure",
            "Synthetic data only",
            "only aggregate numbers",
        ):
            self.assertIn(phrase, self.text)


if __name__ == "__main__":
    unittest.main()
