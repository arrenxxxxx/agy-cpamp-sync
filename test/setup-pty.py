"""Run the npm setup wizard in a private TTY with simulated service commands."""
import datetime
import hashlib
from http.server import BaseHTTPRequestHandler, HTTPServer
import threading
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
    def run_case(self, key, date, mode, locale='zh', url='https://example.invalid'):
        with tempfile.TemporaryDirectory() as tmp:
            home = Path(tmp)
            (home / '.gemini/antigravity-cli/conversations').mkdir(parents=True)
            for command in ('launchctl', 'systemctl'):
                stub = home / command
                stub.write_text("""#!/bin/sh
echo "$*" >> "$HOME/calls"
case "$*" in
  *show*) if [ -f "$HOME/.config/systemd/user/agy-cpamp-sync.service" ]; then printf 'LoadState=loaded\\nActiveState=inactive\\n'; else printf 'LoadState=not-found\\n'; fi ;;
  print*) if [ -f "$HOME/Library/LaunchAgents/io.github.agy-cpamp-sync.plist" ]; then printf 'state = stopped\\n'; else echo 'Could not find service' >&2; exit 1; fi ;;
esac
""")
                stub.chmod(0o700)
            node = shutil.which('node')
            env = dict(PATH=f'{tmp}:{Path(node).parent}:/bin:/usr/bin', HOME=tmp, NO_COLOR='1', LANG=('en_US.UTF-8' if locale=='en' else 'zh_CN.UTF-8'))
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
                def t(zh, en):
                    return zh if locale == 'zh' else en

                send(t('管理面板地址', 'Management dashboard URL'), url)
                send(t('管理 Key（不回显）', 'admin key (hidden)'), 'fake-admin')
                send(t('客户端 Key（不回显）', 'client key (hidden)'), key)
                if not key:
                    send(t('SHA-256（64 位', 'SHA-256 hash (64 hex'), '0' * 64)
                send(t('用量归属邮箱', 'Email to attribute usage to'), 'fixture@example.invalid')
                send(t('绝对路径', 'Absolute paths'), '')
                today = datetime.datetime.now(datetime.timezone.utc).date().isoformat()
                send('YYYY-MM-DD [' + today + ']', date)
                send(t('配置摘要', 'Configuration'))
                send(t('全部历史记录','All history') if date == 'all' else (date or today) + ' 00:00 UTC')
                if url.startswith('http://127.0.0.1:'):
                    send(t('5  测试连接', '5  Test connection'), '5', False)
                    send(t('CPAMP v2 管理接口验证成功', 'CPAMP v2 management API authenticated'))
                send(t('4  取消', '4  Cancel'), {'manual':'', 'automatic':'2', 'cancel':'4'}[mode], mode=='manual')
                if mode == 'automatic':
                    send(t('秒数 30–3600', 'Seconds, 30–3600'), '29')
                    send(t('秒数 30–3600', 'Seconds, 30–3600'), '90')
                    send(t('每 90 秒检查', 'every 90 seconds'), 'yes')
                    send(t('已启动自动上报', 'Automatic sync started'))
                if mode == 'manual':
                    send(t('配置已保存，未上报', 'Config saved. Nothing uploaded'))
                    send('npx --yes agy-cpamp-sync sync')
                if mode == 'cancel':
                    send(t('已取消', 'Canceled'))
                self.assertEqual(proc.wait(timeout=8), 0)
                self.assertNotIn(b'fake-admin', transcript)
                self.assertNotIn(b'fake-client', transcript)
                cfg = home / '.config/agy-cpamp-sync/config.json'
                state = cfg.parent / 'state.sqlite'
                unit = (home / '.config/systemd/user/agy-cpamp-sync.service' if sys.platform=='linux' else
                        home / 'Library/LaunchAgents/io.github.agy-cpamp-sync.plist')
                self.assertFalse(state.exists())
                if mode == 'cancel':
                    self.assertFalse(cfg.exists())
                    self.assertFalse(unit.exists())
                    return
                data = json.loads(cfg.read_text())
                self.assertEqual(cfg.stat().st_mode & 0o777, 0o600)
                self.assertNotIn('CPAMP_CLIENT_API_KEY', data)
                self.assertEqual(data['CPAMP_CLIENT_API_KEY_HASH'], hashlib.sha256(key.encode()).hexdigest() if key else '0'*64)
                self.assertEqual(data.get('AGY_SINCE'), None if date == 'all' else date or today)
                if mode == 'manual':
                    self.assertFalse(unit.exists())
                    self.assertNotIn('SYNC_INTERVAL_SECONDS', data)
                    self.assertNotRegex((home / 'calls').read_text(), r'bootstrap|restart|enable|disable')
                    dry = subprocess.run([node, CLI, 'preview'], env=env, capture_output=True, check=True, timeout=8)
                    self.assertIn(b'"pending":0', dry.stdout)
                    self.assertFalse(state.exists())
                else:
                    self.assertEqual(data['SYNC_INTERVAL_SECONDS'], 90)
                    self.assertTrue(unit.is_file())
                    self.assertTrue((cfg.parent / 'app/i18n.mjs').is_file())
                    state.write_text('dedup-state')
                    before = cfg.read_bytes()
                    status = subprocess.run([node, CLI, 'status'], env=env, capture_output=True, check=True, timeout=8).stdout
                    self.assertIn(t('配置摘要','Configuration').encode(), status)
                    self.assertNotIn(b'fake-admin', status)
                    for _ in range(2):
                        subprocess.run([node, CLI, 'uninstall'], env=env, capture_output=True, check=True, timeout=8)
                        self.assertFalse(unit.exists())
                        self.assertEqual(cfg.read_bytes(), before)
                        self.assertEqual(state.read_text(), 'dedup-state')
            finally:
                os.close(master)
                if proc.poll() is None:
                    proc.kill()
                    proc.wait()

    def test_check_before_cancel(self):
        calls = []

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                calls.append((self.path, self.headers.get('Authorization')))
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.end_headers()
                self.wfile.write(b'{"sessions":[],"total":0}')

            def log_message(self, *args):
                pass

        with HTTPServer(('127.0.0.1', 0), Handler) as server:
            thread = threading.Thread(target=server.serve_forever, daemon=True)
            thread.start()
            try:
                self.run_case('fake-client', '', 'cancel', url=f'http://127.0.0.1:{server.server_port}/admin')
            finally:
                server.shutdown()
                thread.join()
        self.assertEqual(calls, [('/admin/api/v2/cpamp/v0/management/usage/import-sessions?limit=1', 'Bearer fake-admin')])

    def test_setup(self):
        self.run_case('fake-client', '', 'manual', 'en')
        self.run_case('fake-client', '2026-01-01', 'manual')
        self.run_case('', 'all', 'automatic')
        self.run_case('fake-client', '', 'cancel')


if __name__ == '__main__':
    unittest.main()
