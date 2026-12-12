import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest


class RenderTest(unittest.TestCase):
    def test_movies(self):
        for project, size in [('rain', (720, 1280)), ('last_train', (1920, 1080))]:
            with self.subTest(project=project), tempfile.TemporaryDirectory() as tmp:
                output = Path(tmp) / 'sample.mp4'
                script = Path(__file__).resolve().parents[1] / 'projects' / project / 'render.py'
                subprocess.run([sys.executable, script, '--seconds', '1', '--output', output],
                               check=True)
                streams = json.loads(subprocess.check_output([
                    'ffprobe', '-v', 'error', '-show_streams', '-of', 'json', output
                ]))['streams']
                video, audio = streams
                self.assertEqual((video['width'], video['height']), size)
                self.assertEqual(int(video['nb_frames']), 24)
                self.assertEqual(audio['channels'], 2)
                self.assertAlmostEqual(float(audio['duration']), 1, delta=.05)
