"""Server HTTP locale per anteprima desktop con spegnimento automatico alla chiusura della scheda."""

import http.server
import os
import socketserver
import sys
import threading
import time

PORT = 8095
HOST = "127.0.0.1"
ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "site"))


class ThreadingHTTPServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


class PreviewHandler(http.server.SimpleHTTPRequestHandler):
    shutdown_timer = None
    timer_lock = threading.Lock()

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT_DIR, **kwargs)

    @classmethod
    def cancel_shutdown(cls):
        with cls.timer_lock:
            if cls.shutdown_timer is not None:
                cls.shutdown_timer.cancel()
                cls.shutdown_timer = None

    @classmethod
    def schedule_shutdown(cls, httpd, delay_sec=2.0):
        with cls.timer_lock:
            if cls.shutdown_timer is not None:
                cls.shutdown_timer.cancel()

            def _stop():
                time.sleep(0.05)
                httpd.shutdown()

            t = threading.Timer(delay_sec, _stop)
            t.daemon = True
            t.start()
            cls.shutdown_timer = t

    def do_GET(self):
        if not self.path.startswith("/__shutdown"):
            self.cancel_shutdown()
        super().do_GET()

    def do_POST(self):
        if self.path.startswith("/__shutdown"):
            self.send_response(204)
            self.end_headers()
            self.schedule_shutdown(self.server, delay_sec=2.0)
            return
        self.send_response(404)
        self.end_headers()

    def log_message(self, format, *args):
        sys.stdout.write(f"[LOCAL] {self.address_string()} - {format % args}\n")
        sys.stdout.flush()


def main():
    os.chdir(ROOT_DIR)
    with ThreadingHTTPServer((HOST, PORT), PreviewHandler) as httpd:
        print(f"Server locale attivo su http://{HOST}:{PORT}/k/uhnk5yrd6k/index.html")
        print("Si chiudera automaticamente alla chiusura della scheda del browser.")
        sys.stdout.flush()
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            pass
    print("Server locale chiuso.")


if __name__ == "__main__":
    main()

