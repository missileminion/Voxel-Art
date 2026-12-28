"""Serves this folder to your own browser only. Tells the browser never to reuse old copies, so an update always shows up."""
import functools, http.server, os, sys, threading, webbrowser

root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

class Handler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache')
        super().end_headers()
    def log_message(self, *args):
        pass

for port in range(8000, 8020):
    try:
        server = http.server.ThreadingHTTPServer(('127.0.0.1', port), functools.partial(Handler, directory=root))
        break
    except OSError:
        continue
else:
    sys.exit('Ports 8000 to 8019 are all busy. Close other servers and try again.')
url = f'http://localhost:{port}/drone.html'
print(f'Dead Reckoning is running at {url}\nLeave this window open while you play. Close it to stop.', flush=True)
if '--no-open' not in sys.argv:
    threading.Timer(0.5, webbrowser.open, [url]).start()
try:
    server.serve_forever()
except KeyboardInterrupt:
    pass
