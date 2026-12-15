"""Run the npm setup wizard in a private TTY with simulated service commands."""
import datetime
import hashlib
import json
import os
from pathlib import Path
import pty
import select
import shutil
import subprocess
import sys
import tempfile
import unittest

CLI = Path(sys.argv.pop(1) if len(sys.argv) > 1 else 'cli.mjs').resolve()


class Setup(unittest.TestCase):
    def run_case(self, key, date, approve):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / '.gemini/antigravity-cli/conversations').mkdir(parents=True)
            for command in ('launchctl', 'systemctl'):
                stub = home / command
                stub.write_text('#!/bin/sh\necho "$1" >> "$HOME/calls"\n')
                stub.chmod(0o700)
            node = shutil.which('node')
            env = dict(PATH=f'{tmp}:{Path(node).parent}:/bin:/usr/bin', HOME=tmp, NO_COLOR='1', LANG='en_US.UTF-8')
            master, slave = pty.openpty()
            proc = subprocess.Popen([node, CLI, 'setup'], env=env, stdin=slave, stdout=slave, stderr=slave)
            os.close(slave)
            transcript = bytearray()
            offset = 0

            def send(prompt, answer=None, enter=True):
                nonlocal offset
                token = prompt.encode()
                while token not in transcript[offset:]:
                    self.assertTrue(select.select([master], [], [], 8)[0], transcript.decode(errors='replace'))
                    chunk = os.read(master, 4096)
                    self.assertTrue(chunk, transcript)
                    transcript.extend(chunk)
                offset = transcript.index(token, offset) + len(token)
                if answer is not None:
                    os.write(master, (answer + ('\r' if enter else '')).encode())

            try:
                send('管理面板地址', 'https://example.invalid')
                send('管理 Key（不回显）', 'fake-admin')
                send('客户端 Key（不回显）', key)
                if not key:
                    send('SHA-256（64 位', '0' * 64)
                send('用量归属邮箱', 'fixture@example.invalid')
                send('绝对路径', '')
                today = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
                send('YYYY-MM-DD [' + today + ']', date)
                send('秒数 30–3600', '29')
                send('秒数 30–3600', '')
                send('配置摘要')
                send('全部历史记录' if date == 'all' else (date or today) + ' 00:00 UTC')
                send('每 120 秒')
                send('state.sqlite')
                send('3  取消', '\x1b[B\r', False)
                send('8  返回摘要', '7', False)
                send('秒数 30–3600', '90')
                send('每 90 秒')
                send('3  取消', '1', False)
                send('输入 yes', 'yes' if approve else '')
                if approve:
                    send('已安装并启动')
                else:
                    send('3  取消', '3', False)
                    send('已取消')
                self.assertEqual(proc.wait(timeout=8), 0)
                self.assertNotIn(b'ExperimentalWarning: SQLite', transcript)
                self.assertNotIn(b'fake-admin', transcript)
                self.assertNotIn(b'fake-client', transcript)
                cfg = home / '.config/agy-cpamp-sync/config.json'
                self.assertFalse((cfg.parent / 'state.sqlite').exists())
                if not approve:
                    self.assertFalse(cfg.exists())
                    self.assertFalse((home / 'calls').exists())
                    return
                data = json.loads(cfg.read_text())
                self.assertEqual(cfg.stat().st_mode & 0o777, 0o600)
                self.assertNotIn('CPAMP_CLIENT_API_KEY', data)
                self.assertEqual(data['CPAMP_CLIENT_API_KEY_HASH'], hashlib.sha256(key.encode()).hexdigest() if key else '0'*64)
                self.assertEqual(data.get('AGY_SINCE'), None if date == 'all' else date or today)
                self.assertEqual(data['SYNC_INTERVAL_SECONDS'], 90)
                self.assertTrue((home / 'calls').exists())
                self.assertTrue((cfg.parent / 'app/status.mjs').is_file())
                for action in ('status', 'uninstall'):
                    result = subprocess.run([node, CLI, action], env=env, capture_output=True,
                                            check=True, timeout=8)
                    self.assertNotIn(b'ExperimentalWarning: SQLite', result.stdout + result.stderr)
                    if action == 'status':
                        self.assertIn('配置摘要', result.stdout.decode())
                        self.assertIn('90 秒', result.stdout.decode())
                        self.assertNotIn(b'fake-admin', result.stdout)
                        self.assertNotIn(b'fixture@', result.stdout)
                        self.assertFalse((cfg.parent / 'state.sqlite').exists())
            finally:
                os.close(master)
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()

    def test_setup(self):
        for approve in (False, True):
            for key, date in [('fake-client', ''), ('', 'all'), ('fake-client', '2026-01-01')]:
                self.run_case(key, date, approve)


if __name__ == '__main__':
    unittest.main()
