"""H22: the tests are grouped by package, and runtime/AGENTS.md keeps the runtime rules.

A folder under tests/ without an __init__.py is skipped by unittest discovery
without a word, so a test moved there would silently stop running.
"""
import os
import unittest

TESTS = os.path.dirname(os.path.abspath(__file__))
RUNTIME = os.path.dirname(TESTS)


def holds_python(folder):
    """True when a .py file sits anywhere under `folder` (leftover caches do not count)."""
    for _, dirs, files in os.walk(folder):
        dirs[:] = [d for d in dirs if d != "__pycache__" and not d.startswith(".")]
        if any(f.endswith(".py") for f in files):
            return True
    return False


def layout_problems(tests, runtime):
    """Return one line per layout rule broken under `tests`.

    Folders that hold no .py file (a __pycache__ git leaves behind after a
    branch switch, a dot-folder) are ignored, so local leftovers do not fail.
    """
    problems = []
    me = os.path.basename(__file__)
    for name in sorted(os.listdir(tests)):
        path = os.path.join(tests, name)
        if os.path.isfile(path):
            if name.startswith("test") and name.endswith(".py") and name != me:
                problems.append(f"{name}: move it into tests/<package>/")
            continue
        if not holds_python(path):
            continue
        if name != "gpu" and (name == "tests" or not os.path.isfile(os.path.join(runtime, name, "__init__.py"))):
            problems.append(f"{name}/: no package runtime/{name}/")
        for folder, dirs, files in os.walk(path):
            dirs[:] = sorted(d for d in dirs if d != "__pycache__" and not d.startswith("."))
            if holds_python(folder) and "__init__.py" not in files:
                rel = os.path.relpath(folder, tests).replace(os.sep, "/")
                problems.append(f"{rel}/: no __init__.py, so discovery skips it")
    return problems


def write(path, text=""):
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(text)


class LayoutTest(unittest.TestCase):
    def test_tests_are_grouped_by_package(self):
        self.assertEqual(layout_problems(TESTS, RUNTIME), [])

    def test_every_package_folder_holds_tests(self):
        folders = [n for n in os.listdir(TESTS) if os.path.isdir(os.path.join(TESTS, n)) and holds_python(os.path.join(TESTS, n))]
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
            write(os.path.join(tests, "gpu", "test_cuda.py"))
            self.assertEqual(layout_problems(tests, runtime), [])
            write(os.path.join(tests, "test_flat.py"))
            write(os.path.join(tests, "latent_hub_extra", "test_x.py"))
            os.remove(os.path.join(tests, "gpu", "__init__.py"))
            self.assertEqual(layout_problems(tests, runtime), [
                "gpu/: no __init__.py, so discovery skips it",
                "latent_hub_extra/: no package runtime/latent_hub_extra/",
                "latent_hub_extra/: no __init__.py, so discovery skips it",
                "test_flat.py: move it into tests/<package>/",
            ])

    def test_nested_folders_and_lone_rules_are_reported(self):
        import tempfile
        with tempfile.TemporaryDirectory() as root:
            runtime, tests = os.path.join(root, "runtime"), os.path.join(root, "runtime", "tests")
            write(os.path.join(runtime, "latent_hub", "__init__.py"))
            write(os.path.join(tests, "__init__.py"))
            write(os.path.join(tests, "latent_hub", "__init__.py"))
            write(os.path.join(tests, "latent_hub", "test_hub.py"))
            # A nested folder without __init__.py: discovery would skip it silently.
            write(os.path.join(tests, "latent_hub", "deep", "test_deep.py"))
            # A folder with __init__.py but no runtime package: only the package rule.
            write(os.path.join(tests, "nowhere", "__init__.py"))
            write(os.path.join(tests, "nowhere", "test_n.py"))
            write(os.path.join(tests, "tests", "__init__.py"))
            write(os.path.join(tests, "tests", "test_t.py"))
            write(os.path.join(tests, "testfoo.py"))
            self.assertEqual(layout_problems(tests, runtime), [
                "latent_hub/deep/: no __init__.py, so discovery skips it",
                "nowhere/: no package runtime/nowhere/",
                "testfoo.py: move it into tests/<package>/",
                "tests/: no package runtime/tests/",
            ])

    def test_leftovers_without_python_are_ignored(self):
        import tempfile
        with tempfile.TemporaryDirectory() as root:
            runtime, tests = os.path.join(root, "runtime"), os.path.join(root, "runtime", "tests")
            write(os.path.join(tests, "__init__.py"))
            write(os.path.join(tests, "gpu", "__pycache__", "test_x.cpython-313.pyc"))
            write(os.path.join(tests, ".pytest_cache", "README.md"))
            write(os.path.join(tests, "latent_hub_old", "__pycache__", "test_y.cpython-313.pyc"))
            self.assertEqual(layout_problems(tests, runtime), [])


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
