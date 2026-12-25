import hashlib
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


SCRIPT = Path(__file__).with_name("prepare-relay-release-history.py")


class RelayReleaseHistory(unittest.TestCase):
    def test_build_from_published_digests(self):
        baseline = SCRIPT.parent.parent / "docker/relay-release-history.json"
        platforms = json.loads(baseline.read_text())["platforms"]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for platform in platforms:
                binary = root / platform / ("multica.exe" if platform.startswith("windows-") else "multica")
                binary.parent.mkdir()
                binary.write_bytes(platform.encode())
            subprocess.run([sys.executable, SCRIPT, "--current", root, "--baseline", baseline], check=True)
            for platform, previous in platforms.items():
                with self.subTest(platform=platform):
                    name = "multica.exe" if platform.startswith("windows-") else "multica"
                    manifest = root / platform / (name + ".relay-history.json")
                    self.assertEqual(json.loads(manifest.read_text()), {
                        "current_sha256": hashlib.sha256(platform.encode()).hexdigest(),
                        "previous_sha256": [previous["current_sha256"], *previous["previous_sha256"]],
                    })

    def test_history_across_publications(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)

            def publish(label, platforms, previous=None):
                folder = root / label
                for platform, data in platforms.items():
                    binary = folder / platform / ("multica.exe" if platform.startswith("windows") else "multica")
                    binary.parent.mkdir(parents=True)
                    binary.write_bytes(data)
                command = [sys.executable, SCRIPT, "--current", folder]
                if previous:
                    command.extend(["--previous", previous])
                subprocess.run(command, check=True)
                return folder

            def history(folder, platform="linux-amd64", name="multica"):
                return json.loads((folder / platform / (name + ".relay-history.json")).read_text())

            sha = lambda data: hashlib.sha256(data).hexdigest()
            first = publish("one", {"linux-amd64": b"one"})
            second = publish("two", {"linux-amd64": b"two", "windows-arm64": b"win"}, first)
            third = publish("three", {"linux-amd64": b"three"}, second)
            self.assertEqual(history(first)["previous_sha256"], [])
            self.assertEqual(history(second, "windows-arm64", "multica.exe")["previous_sha256"], [])
            self.assertEqual(history(third), {"current_sha256": sha(b"three"), "previous_sha256": [sha(b"two"), sha(b"one")]})
            repeated = publish("repeat", {"linux-amd64": b"three"}, third)
            self.assertEqual(history(repeated), history(third))
            rollback = publish("rollback", {"linux-amd64": b"two"}, third)
            self.assertEqual(history(rollback), history(second))
            (second / "linux-amd64/multica").write_bytes(b"foreign")
            with self.assertRaises(subprocess.CalledProcessError):
                publish("invalid", {"linux-amd64": b"new"}, second)


if __name__ == "__main__":
    unittest.main()
