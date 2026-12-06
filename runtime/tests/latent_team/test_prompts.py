"""Card H18 move (W3): the team's prompts and role order live in latent_team/prompts.py, which needs
no torch, and team.py only re-exports them. Standard library only, so it runs without torch."""
import ast
import unittest
from pathlib import Path

from latent_team import prompts

NAMES = {"ROLES", "chain_roles", "LATENT_PROMPTS", "TEXT_PROMPTS", "SINGLE_PROMPT"}
TEAM = Path(prompts.__file__).with_name("team.py")


class PromptsTest(unittest.TestCase):
    def test_prompts_load_without_torch_and_keep_their_values(self):
        self.assertEqual(prompts.ROLES, ("planner", "critic", "refiner"))
        self.assertEqual(prompts.chain_roles(3), prompts.ROLES)
        self.assertEqual(prompts.chain_roles(4), ("planner", "critic", "refiner", "critic"))
        self.assertEqual(set(prompts.LATENT_PROMPTS), {"planner", "critic", "refiner", "solver"})
        self.assertIs(prompts.TEXT_PROMPTS["planner"], prompts.LATENT_PROMPTS["planner"])
        self.assertIn("{question}", prompts.SINGLE_PROMPT)
        source = ast.parse(Path(prompts.__file__).read_text(encoding="utf-8"))
        self.assertFalse([node for node in source.body if isinstance(node, (ast.Import, ast.ImportFrom))],
                         "prompts.py imports nothing, so it never needs torch")

    def test_team_re_exports_the_names_and_does_not_define_them(self):
        tree = ast.parse(TEAM.read_text(encoding="utf-8"))
        imported = {alias.name for node in tree.body if isinstance(node, ast.ImportFrom)
                    and node.module == "prompts" and node.level == 1 for alias in node.names}
        self.assertEqual(imported, NAMES)
        defined = {target.id for node in tree.body if isinstance(node, ast.Assign)
                   for target in node.targets if isinstance(target, ast.Name)}
        defined |= {node.name for node in tree.body if isinstance(node, ast.FunctionDef)}
        self.assertFalse(defined & NAMES, "a copy in team.py could drift from prompts.py")


if __name__ == "__main__":
    unittest.main()
