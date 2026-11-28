import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from release_notes import generate_notes


SCRIPT = Path(__file__).with_name("release_notes.py").resolve()


class ReleaseNotesTests(unittest.TestCase):
    def setUp(self):
        self.previous_cwd = os.getcwd()
        self.directory = tempfile.TemporaryDirectory()
        os.chdir(self.directory.name)
        self.addCleanup(self.cleanup)
        self.git("init", "-b", "main")
        self.git("config", "user.name", "BroQR test")
        self.git("config", "user.email", "test@example.invalid")
        self.first = self.commit("Initial app")
        self.second = self.commit("Add browser drops")
        self.head = self.commit("Add Clear button")

    def cleanup(self):
        os.chdir(self.previous_cwd)
        self.directory.cleanup()

    def git(self, *args):
        return subprocess.check_output(
            ["git", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", *args],
            text=True,
            stderr=subprocess.DEVNULL,
        ).strip()

    def commit(self, subject):
        self.git("commit", "--allow-empty", "-m", subject)
        return self.git("rev-parse", "HEAD")

    def release(self, sha, tag="previous-build", **extra):
        return {"tag_name": tag, "target_commitish": sha, **extra}

    def notes(self, releases, head=None):
        return generate_notes(head or self.head, "current-build", releases, "idan/broqr")

    def test_build_link_and_commits_since_previous_draft(self):
        notes = self.notes([self.release(self.second, draft=True)])
        self.assertTrue(notes.startswith(f"Build: [`{self.head[:7]}`](https://github.com/idan/broqr/commit/{self.head})\n"))
        self.assertIn(f"- [`{self.head[:7]}`]", notes)
        self.assertIn("Add Clear button", notes)
        self.assertNotIn("Add browser drops", notes)
        self.assertNotIn("Initial app", notes)
        for removed_boilerplate in ["Workflow:", "unsigned", "Windows x64", "macOS universal", "stays a draft"]:
            self.assertNotIn(removed_boilerplate, notes)

    def test_first_release_lists_all_commits_oldest_first(self):
        notes = self.notes([])
        self.assertLess(notes.index("Initial app"), notes.index("Add browser drops"))
        self.assertLess(notes.index("Add browser drops"), notes.index("Add Clear button"))
        self.assertEqual(len([line for line in notes.splitlines() if line.startswith("- ")]), 3)

    def test_rerun_excludes_its_own_draft(self):
        notes = self.notes([
            self.release(self.head, "current-build", draft=True),
            self.release(self.second),
        ])
        self.assertIn("Add Clear button", notes)
        self.assertNotIn("No new commits", notes)
        self.assertNotIn("Add browser drops", notes)

    def test_release_of_same_commit_has_no_new_commits(self):
        notes = self.notes([self.release(self.head, "another-build")])
        self.assertIn("No new commits.", notes)
        self.assertNotIn("- ", notes)

    def test_newest_released_ancestor_wins_regardless_of_api_order(self):
        releases = [self.release(self.second, "newer"), self.release(self.first, "older")]
        for ordered in [releases, releases[::-1]]:
            notes = self.notes(ordered)
            self.assertIn("Add Clear button", notes)
            self.assertNotIn("Add browser drops", notes)

    def test_later_builds_do_not_change_notes_when_rerunning_an_older_build(self):
        future = self.commit("Future change")
        notes = self.notes([self.release(future, "future-build"), self.release(self.second)])
        self.assertIn("Add Clear button", notes)
        self.assertNotIn("Future change", notes)
        self.assertNotIn("Add browser drops", notes)

    def test_unrelated_branch_releases_are_not_a_baseline(self):
        self.git("checkout", "-b", "other", self.first)
        unrelated = self.commit("Unrelated work")
        notes = self.notes([self.release(unrelated), self.release(self.first, "older")])
        self.assertIn("Add browser drops", notes)
        self.assertIn("Add Clear button", notes)
        self.assertNotIn("Unrelated work", notes)

    def test_published_tag_is_used_instead_of_a_moving_target_branch(self):
        self.git("tag", "-a", "v1", self.second, "-m", "Release")
        notes = self.notes([self.release("main", "v1", draft=False)])
        self.assertIn("Add Clear button", notes)
        self.assertNotIn("Add browser drops", notes)

    def test_unresolvable_draft_targets_do_not_hide_changes(self):
        notes = self.notes([self.release("main"), self.release("f" * 40, "missing")])
        self.assertIn("Initial app", notes)
        self.assertIn("Add Clear button", notes)

    def test_commit_subject_is_literal_and_never_executed(self):
        head = self.commit("Fix [preview] *scaling* <tag> $(touch surprise); `echo unsafe`")
        notes = self.notes([self.release(self.head)], head)
        self.assertIn(r"Fix \[preview\] \*scaling\* \<tag\>", notes)
        self.assertIn(r"\`echo unsafe\`", notes)
        self.assertFalse(Path("surprise").exists())

    def test_cli_reads_all_paginated_release_pages(self):
        pages = [[self.release(self.first, "oldest")], [self.release(self.second)]]
        result = subprocess.run(
            [sys.executable, str(SCRIPT), "--commit", self.head, "--tag", "current-build", "--repository", "idan/broqr"],
            input=json.dumps(pages), capture_output=True, text=True, check=True,
        )
        self.assertIn("Add Clear button", result.stdout)
        self.assertNotIn("Add browser drops", result.stdout)

    def test_missing_build_commit_fails_instead_of_creating_wrong_notes(self):
        with self.assertRaises(ValueError):
            self.notes([], "f" * 40)


if __name__ == "__main__":
    unittest.main()
