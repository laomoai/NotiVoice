"""Local-only timing/redirect fixture. Never logs body, headers, URL query or keys."""
import argparse, base64, json, re, time
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock

ap=argparse.ArgumentParser();ap.add_argument('--ready',required=True);ap.add_argument('--counts',required=True);ap.add_argument('--test-source',required=True);args=ap.parse_args()
match=re.search(r'static let validMP3 = Data\(base64Encoded:"([A-Za-z0-9+/=]+)"\)',Path(args.test_source).read_text());assert match
fixture=base64.b64decode(match.group(1));counts={'timed':0,'timed-old':0,'redirect':0,'forbidden':0,'other':0,'fixtureBodyVerified':0,'oldHeaderVerified':0,'newHeaderVerified':0};lock=Lock()
def record(path,body,model=None):
    with lock:
        counts[path if path in counts and path!='fixtureBodyVerified' else 'other']+=1
        if body==b'fixture':counts['fixtureBodyVerified']+=1
        if path=='timed-old' and model=='s2.1-pro-free':counts['oldHeaderVerified']+=1
        if path=='timed' and model=='s3-pro-free':counts['newHeaderVerified']+=1
        Path(args.counts).write_text(json.dumps(counts,sort_keys=True))

class Handler(BaseHTTPRequestHandler):
    def log_message(self,*_):pass
    def do_POST(self):
        raw=self.rfile.read(int(self.headers.get('Content-Length','0')))
        route=self.path.lstrip('/') if self.path in ('/timed','/timed-old','/redirect','/forbidden') else 'other';record(route,raw,self.headers.get('model'))
        if route in ('timed','timed-old'):
            time.sleep(.18);self.send_response(200);self.send_header('Content-Type','audio/mpeg');self.send_header('ratelimit-scope','tts:s2.1-pro-free' if route=='timed-old' else 'tts:s3-pro-free');self.send_header('Content-Length',str(len(fixture)));self.end_headers()
            self.wfile.write(fixture[:200]);self.wfile.flush();time.sleep(.25);self.wfile.write(fixture[200:]);self.wfile.flush()
        elif route=='redirect':
            self.send_response(307);self.send_header('Location',f'http://127.0.0.1:{self.server.server_port}/forbidden');self.send_header('Content-Length','0');self.end_headers()
        else:
            self.send_response(500);self.send_header('Content-Length','0');self.end_headers()
    def do_GET(self):record('other',b'');self.send_response(500);self.end_headers()

server=ThreadingHTTPServer(('127.0.0.1',0),Handler)
Path(args.ready).write_text(f'http://127.0.0.1:{server.server_port}')
server.serve_forever()
