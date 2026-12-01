#!/usr/bin/env python3
"""在同一个 Java 仓库上测 IntelliJ Language Server 的冷索引、查询延迟、RSS 与索引体积。

用法：
  python3 tools/compare-intellij.py <repo> [--timeout 900]

只用标准库；服务器路径固定为本机的 intellij-server-2027.1。
"""

import json
import os
import pathlib
import select
import shutil
import statistics
import subprocess
import sys
import threading
import time

SERVER = os.path.expanduser("~/.dsh/lsp-bin/intellij-server-2027.1/bin/intellij-server")
EULA = "cd82e6cdaf2790f1"
ROOT = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "/Users/simon/Documents/workspace/pims-warehouse-service").resolve()
TIMEOUT = float(sys.argv[sys.argv.index("--timeout") + 1]) if "--timeout" in sys.argv else 900.0

WORK = pathlib.Path("/tmp/ij-compare")
SYSTEM = WORK / "system"
INDEX = WORK / "index"
LOG = WORK / "log"
REUSE = "--reuse" in sys.argv
if not REUSE:
    for path in (SYSTEM, INDEX, LOG):
        shutil.rmtree(path, ignore_errors=True)
        path.mkdir(parents=True, exist_ok=True)
else:
    LOG.mkdir(parents=True, exist_ok=True)
    lock_file = SYSTEM / ".app.lock"
    if lock_file.exists():
        lock_file.unlink(missing_ok=True)

ROOT_URI = ROOT.as_uri()
FILES = {
    "controller": ROOT / "pims-warehouse-service-application/src/main/java/com/yibuyun/pims/warehouse/controller/web/ProductWarehouseStockController.java",
    "service": ROOT / "pims-warehouse-service-application/src/main/java/com/yibuyun/pims/warehouse/service/ProductWarehouseStockService.java",
    "inventory": ROOT / "pims-warehouse-service-application/src/main/java/com/yibuyun/pims/warehouse/service/impl/JstInventoryServiceImpl.java",
    "handler": ROOT / "pims-warehouse-service-application/src/main/java/com/yibuyun/pims/warehouse/handler/taskOut/InventoryAllocationOutHandler.java",
}
CASES = [
    ("definition", "controller", "productWarehouseStockService.fixDefectiveStock", "fixDefectiveStock", "service 调用 → 定义"),
    ("implementation", "service", "void fixDefectiveStock", "fixDefectiveStock", "接口方法声明 → 实现"),
    ("references", "service", "void fixDefectiveStock", "fixDefectiveStock", "接口方法声明 → 引用"),
    ("definition", "inventory", "jstAllocateKcUploadConfig.getGoCoId", "getGoCoId", "Lombok getter → 字段"),
    ("definition", "handler", "new SkuQueryReq()", "SkuQueryReq", "外部 SDK 类 → 定义"),
    ("hover", "controller", "productWarehouseStockService.fixDefectiveStock", "fixDefectiveStock", "service 调用 → 悬停"),
    ("documentSymbol", "controller", "class ProductWarehouseStockController", "ProductWarehouseStockController", "文件符号（诊断）"),
    ("hover", "service", "void fixDefectiveStock", "fixDefectiveStock", "接口方法声明 → 悬停（诊断）"),
]


def du_mb(path):
    total = 0
    if not path.exists():
        return 0
    for current, _dirs, names in os.walk(path):
        for name in names:
            try:
                total += os.path.getsize(os.path.join(current, name))
            except OSError:
                pass
    return round(total / 1024 / 1024, 1)


class Client:
    def __init__(self, process):
        self.process = process
        self.next_id = 0
        self.notifications = []
        self.errors = []
        self.stderr_lines = []
        self._stderr_thread = threading.Thread(target=self._read_stderr, daemon=True)
        self._stderr_thread.start()
        self.peak_rss_mb = 0
        self._rss_stop = False
        self._rss_thread = threading.Thread(target=self._sample_rss, daemon=True)
        self._rss_thread.start()

    def _read_stderr(self):
        for raw in self.process.stderr:
            self.stderr_lines.append(raw.decode("utf-8", "replace").rstrip())
            if len(self.stderr_lines) > 400:
                del self.stderr_lines[:200]

    def _sample_rss(self):
        while not self._rss_stop:
            try:
                output = subprocess.check_output(["ps", "-o", "rss=", "-p", str(self.process.pid)], text=True).strip()
                if output:
                    self.peak_rss_mb = max(self.peak_rss_mb, round(int(output) / 1024, 1))
            except (subprocess.SubprocessError, ValueError):
                pass
            time.sleep(0.5)

    def send(self, message):
        body = json.dumps(dict(message, jsonrpc="2.0")).encode("utf-8")
        self.process.stdin.write(b"Content-Length: %d\r\n\r\n" % len(body))
        self.process.stdin.write(body)
        self.process.stdin.flush()

    def recv(self):
        length = 0
        while True:
            line = self.process.stdout.readline()
            if not line:
                return None
            if line in (b"\r\n", b"\n"):
                break
            if line.lower().startswith(b"content-length:"):
                length = int(line.split(b":", 1)[1].strip())
        body = self.process.stdout.read(length)
        if not body:
            return None
        return json.loads(body)

    def _answer_request(self, message):
        self.send({"id": message["id"], "result": None})

    def request(self, method, params, timeout=None):
        self.next_id += 1
        request_id = self.next_id
        self.send({"id": request_id, "method": method, "params": params})
        deadline = time.time() + (timeout or TIMEOUT)
        while time.time() < deadline:
            message = self.recv()
            if message is None:
                raise RuntimeError(f"server exited while waiting for {method}\n" + "\n".join(self.stderr_lines[-20:]))
            if "id" in message and "method" in message:
                self._answer_request(message)
                continue
            if "id" in message and "method" not in message:
                if message.get("id") != request_id:
                    continue
                if "error" in message:
                    raise RuntimeError(f"{method} failed: {json.dumps(message['error'], ensure_ascii=False)}")
                return message.get("result")
            if "method" in message:
                self.notifications.append(message["method"])
        raise TimeoutError(f"timeout waiting for {method}")

    def notify(self, method, params):
        self.send({"method": method, "params": params})

    def wait_for(self, wanted, timeout=None):
        deadline = time.time() + (timeout or TIMEOUT)
        while time.time() < deadline:
            message = self.recv()
            if message is None:
                raise RuntimeError("server exited while waiting for " + wanted + "\n" + "\n".join(self.stderr_lines[-20:]))
            if "id" in message and "method" in message:
                self._answer_request(message)
                continue
            if "method" in message:
                self.notifications.append(message["method"])
                if message["method"] == wanted:
                    return message
        raise TimeoutError("timeout waiting for " + wanted)

    def stop(self):
        self._rss_stop = True


def position_of(path, line_contains, needle):
    lines = path.read_text(encoding="utf-8").split("\n")
    for index, line in enumerate(lines):
        if line_contains in line:
            char = line.index(needle) + 1
            return {"line": index, "character": char}, "\n".join(lines)
    raise RuntimeError(f"line not found: {line_contains}")


def main():
    env = os.environ.copy()
    env["IJ_JAVA_OPTIONS"] = f"-Didea.log.path={LOG}"
    command = [
        SERVER, "--stdio", f"--eula={EULA}",
        f"--system-path={SYSTEM}", "--data-sharing=none", "--log-level=INFO",
    ]
    print(json.dumps({"event": "spawn", "repo": str(ROOT), "server": SERVER}, ensure_ascii=False), flush=True)
    started = time.time()
    process = subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, env=env)
    client = Client(process)
    try:
        init_started = time.time()
        init_result = client.request("initialize", {
            "processId": None,
            "clientInfo": {"name": "dsh-lsp-compare"},
            "rootUri": ROOT_URI,
            "rootPath": str(ROOT),
            "workspaceFolders": [{"uri": ROOT_URI, "name": ROOT.name}],
            "capabilities": {
                "window": {"workDoneProgress": True},
                "textDocument": {
                    "definition": {"linkSupport": True},
                    "implementation": {"linkSupport": True},
                    "hover": {"contentFormat": ["markdown", "plaintext"]},
                },
            },
            "initializationOptions": {
                "indexDir": str(INDEX),
                "buildTools": {ROOT_URI: "maven"},
            },
        }, timeout=TIMEOUT)
        init_ms = round((time.time() - init_started) * 1000)
        print(json.dumps({"event": "initialize", "ms": init_ms, "capabilities": init_result.get("capabilities", {})}, ensure_ascii=False), flush=True)
        client.notify("initialized", {})
        ready_started = time.time()
        client.wait_for("intellij/ready-for-test", timeout=TIMEOUT)
        ready_ms = round((time.time() - ready_started) * 1000)
        total_ms = round((time.time() - started) * 1000)
        sizes = {
            "workspaceIndexMB": du_mb(INDEX),
            "systemPathMB": du_mb(SYSTEM),
            "logMB": du_mb(LOG),
        }
        print(json.dumps({"event": "ready", "readyMs": ready_ms, "totalMs": total_ms, "sizes": sizes, "peakRssMB": client.peak_rss_mb}, ensure_ascii=False), flush=True)

        # ready-for-test 只表示索引刷盘；Maven 导入/项目模型可能还在跑。等导入状态或最多 90s。
        import_seen = []
        wait_deadline = time.time() + 90
        while time.time() < wait_deadline:
            readable, _, _ = select.select([client.process.stdout], [], [], 1.0)
            if not readable:
                continue
            message = client.recv()
            if message is None:
                break
            if "id" in message and "method" in message:
                client._answer_request(message)
                continue
            if "method" not in message:
                continue
            method = message["method"]
            params = message.get("params") or {}
            client.notifications.append(method)
            summary = {}
            if isinstance(params, dict):
                for key in ("status", "state", "kind", "progress", "message", "uri", "projectUri"):
                    if key in params:
                        summary[key] = params[key]
            print(json.dumps({"event": "notification", "method": method, "summary": summary}, ensure_ascii=False), flush=True)
            if "workspaceImport" in method or "serverStatus" in method:
                import_seen.append(method)
                status = str(params.get("status") or params.get("state") or "").lower()
                if any(word in status for word in ("finish", "success", "done", "idle", "ready", "complete")):
                    break
        print(json.dumps({"event": "importWaitDone", "seen": import_seen, "seconds": round(90 - max(0, wait_deadline - time.time()))}, ensure_ascii=False), flush=True)

        results = []
        for operation, key, line_contains, needle, label in CASES:
            path = FILES[key]
            position, text = position_of(path, line_contains, needle)
            uri = path.as_uri()
            for attempt in range(3):
                client.notify("textDocument/didOpen", {"textDocument": {"uri": uri, "languageId": "java", "version": 1, "text": text}})
                time.sleep(0.12)
                params = {"textDocument": {"uri": uri}, "position": position}
                if operation == "references":
                    params["context"] = {"includeDeclaration": True}
                query_started = time.time()
                try:
                    result = client.request(f"textDocument/{operation}", params, timeout=120)
                    error = None
                except Exception as exc:  # noqa: BLE001 - 记录即可
                    result = None
                    error = str(exc)
                elapsed = round((time.time() - query_started) * 1000)
                client.notify("textDocument/didClose", {"textDocument": {"uri": uri}})
                count = len(result) if isinstance(result, list) else (1 if result else 0)
                sample = ""
                if operation == "hover" and isinstance(result, dict):
                    value = result.get("contents")
                    sample = value.get("value", "") if isinstance(value, dict) else str(value)
                    sample = sample.split("\n")[1] if "\n" in sample else sample[:80]
                results.append({"label": label, "operation": operation, "attempt": attempt + 1, "ms": elapsed, "count": count, "error": error, "hover": sample})
                print(json.dumps(results[-1], ensure_ascii=False), flush=True)
                time.sleep(0.1)

        by_label = {}
        for item in results:
            by_label.setdefault(item["label"], []).append(item)
        summary = []
        for label, items in by_label.items():
            times = [item["ms"] for item in items]
            summary.append({
                "label": label,
                "operation": items[0]["operation"],
                "minMs": min(times),
                "medianMs": round(statistics.median(times)),
                "maxMs": max(times),
                "counts": [item["count"] for item in items],
                "errors": [item["error"] for item in items if item["error"]],
            })
        print(json.dumps({"event": "queries", "summary": summary, "peakRssMB": client.peak_rss_mb, "sizes": sizes, "totalMs": total_ms}, ensure_ascii=False, indent=2), flush=True)
    finally:
        client.stop()
        try:
            process.stdin.close()
        except OSError:
            pass
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
        print(json.dumps({"event": "done", "exit": process.returncode, "stderrTail": client.stderr_lines[-8:]}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
