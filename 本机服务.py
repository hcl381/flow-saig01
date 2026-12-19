"""街区客流本机服务，网页及推理仅使用回环地址。"""

import argparse
import hashlib
import http.client
import json
import math
import os
import re
from pathlib import Path
import shutil
import webbrowser
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import unquote


ADDRESS = ("127.0.0.1", 15216)
HOST = "%s:%d" % ADDRESS
URL = "http://" + HOST + "/"
ROOT = Path(__file__).resolve().parent / "正式版"
SERVICE_ID = hashlib.sha256(("street-flow-v2/" + str(ROOT)).encode()).hexdigest()
MODEL = "qwen3:4b"
LIMIT = 8192
TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".wasm": "application/wasm",
    ".onnx": "application/octet-stream",
    ".zip": "application/zip",
    ".txt": "text/plain; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
}


def number(value, integer=False):
    if type(value) not in (int, float) or not math.isfinite(value) or value < 0:
        raise ValueError
    if integer and (int(value) != value or value > 9007199254740991):
        raise ValueError
    return value


def build_prompt(data):
    if not isinstance(data, dict) or set(data) != {"summary", "history"}:
        raise ValueError
    s, history = data["summary"], data["history"]
    if not isinstance(s, dict) or set(s) != set("raw corrected doubts region area thresholds quality frames".split()):
        raise ValueError
    for field in ("raw", "corrected", "doubts", "frames"):
        number(s[field], True)
    if (not 1 <= s["frames"] <= 60 or type(s["region"]) is not bool
            or s["quality"] not in ("fast", "detail")):
        raise ValueError
    area, limits = s["area"], s["thresholds"]
    if area is not None and not number(area):
        raise ValueError
    if limits is not None:
        if not isinstance(limits, list) or len(limits) != 3:
            raise ValueError
        if not 0 < number(limits[0]) < number(limits[1]) < number(limits[2]):
            raise ValueError
    allowed = ["recount", "inspect"]
    if area is not None and limits is not None:
        allowed.append("density")
    if not isinstance(history, list) or len(history) > 3:
        raise ValueError
    for record in history:
        if not isinstance(record, dict) or record["tool"] not in allowed:
            raise ValueError
        allowed.remove(record["tool"])
        if record["tool"] == "density":
            if set(record) != {"tool", "density", "level", "margin"}:
                raise ValueError
            for key in ("density", "margin"):
                if record[key] is not None:
                    number(record[key])
            if record["level"] is not None and number(record["level"], True) > 3:
                raise ValueError
        else:
            if set(record) != {"tool", "before", "after"}:
                raise ValueError
            number(record["before"], True)
            number(record["after"], True)
    if history:
        allowed.append("finish")
    instruction = (
        "你是街区客流计数复核助手。根据真实统计选择下一步，仅返回 JSON 对象 action 和 reason。"
        "raw原始人数，corrected修正人数，doubts疑点数，region是否选区，area实际平方米，thresholds预警阈值。"
        "首步优先视觉复测。recount切换快速或精细模式全图重算；inspect对最需复核的局部裁切重扫；"
        "density核算密度与距最近阈值的差值。history是已完成工具结果，before/after只代表该工具复测前后人数。"
        "根据已有差异决定是否仍需复测，证据足够时选finish结束并提醒人工复核；缺少面积或阈值时可提醒补齐。"
        "reason仅写复核建议及目的。只用一句中文，最多60字，不含任何数字、中文数词、数量或百分比。"
        "疑点数量不是人数差异，严禁将疑点当成误差。全图重算只说切换模式，不指明具体模式。密度工具只核查密度。"
        "禁止总结现状，禁止声称已修正、已确认或安全，禁止复述数字、比较疑点和阈值或作处置决策。"
        "action只能从以下选项中选择：" + "、".join(allowed)
    )
    context = "首次分析，尚未执行任何复测。" if not history else "根据工具记录决定下一步。"
    context += "已提供实际面积。" if area is not None else "未提供实际面积。"
    context += "只写建议做什么、目的是什么，不要断言事实。"
    return [{"role": "system", "content": instruction},
            {"role": "user", "content": json.dumps(data, separators=(",", ":")) + context}], allowed


def decision(content, allowed):
    obj = json.loads(content)
    if not isinstance(obj, dict) or set(obj) != {"action", "reason"} or obj["action"] not in allowed:
        raise ValueError
    reason = obj["reason"]
    if (not isinstance(reason, str) or len(reason.strip()) > 120
            or not any("\u4e00" <= c <= "\u9fff" for c in reason)
            or any(ord(c) < 32 for c in reason.strip())):
        raise ValueError
    reason = reason.strip()
    if re.search(r"[0-9０-９%％]|[零〇一二三四五六七八九十百千万亿两]+\s*(?:人|名|个|处|点|次|张|位|米|平方米|级|帧|倍|成|秒|分钟|分之)|"
                 r"(?:为|有|约|等于|超过|低于|高于|达到|相差|差值|误差|差异|共计|总计|[=：:])\s*[零〇一二三四五六七八九十百千万亿两]+(?!致|步)|"
                 r"安全|风险|危险|可控|达标|正常|无需|放心|"
                 r"已确认|已修正|已完成|已排除|误差为|差异为|疏散|封闭|限流|放行|解除|处置|疏导|报警", reason):
        reason = "模型理由含数值或越界表述，已隐藏。请人工核实工具结果。"
    return {"action": obj["action"], "reason": reason, "model": MODEL}


def ollama(payload=None):
    # HTTPConnection 不读取系统代理，也不跟随重定向。
    conn = http.client.HTTPConnection("127.0.0.1", 11434, timeout=90 if payload else 3)
    try:
        if payload is None:
            conn.request("GET", "/api/tags")
        else:
            conn.request("POST", "/api/chat", json.dumps(payload).encode(),
                         {"Content-Type": "application/json"})
        response = conn.getresponse()
        if response.status != 200:
            raise OSError("Ollama 请求失败")
        data = json.loads(response.read(1024 * 1024))
        if not isinstance(data, dict):
            raise ValueError
        return data
    finally:
        conn.close()


def model_status():
    try:
        available = any(isinstance(m, dict) and m.get("name") == MODEL
                        for m in ollama()["models"])
    except (OSError, http.client.HTTPException, ValueError, KeyError, TypeError, RecursionError):
        available = False
    result = {"available": available, "local": True, "model": MODEL}
    if not available:
        result["message"] = "请启动本机 Ollama 并安装 qwen3:4b。"
    return result


class Handler(BaseHTTPRequestHandler):
    timeout = 15

    def log_message(self, *args):
        pass

    def do_HEAD(self):
        self.serve(False)

    def do_GET(self):
        if self.path.startswith("/api/"):
            return self.agent()
        self.serve(True)

    def do_POST(self):
        self.agent()

    def reply(self, code, data):
        body = json.dumps(data).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        self.end_headers()
        self.wfile.write(body)

    def agent(self):
        origin = URL.rstrip("/")
        if (self.headers.get_all("Host") != [HOST]
                or self.headers.get_all("Origin", [] if self.command == "POST" else [origin]) != [origin]
                or self.headers.get("Sec-Fetch-Site", "same-origin") != "same-origin"):
            return self.reply(403, {"error": "仅接受同源请求。"})
        if self.path == "/api/agent/status" and self.command == "GET":
            return self.reply(200, model_status())
        if self.path != "/api/agent/step" or self.command != "POST":
            return self.reply(404, {"error": "接口或请求方式错误。"})
        if self.headers.get_content_type() != "application/json":
            return self.reply(415, {"error": "仅支持 JSON。"})
        size = self.headers.get("Content-Length", "")
        if ("Transfer-Encoding" in self.headers or len(self.headers.get_all("Content-Length", [])) != 1
                or not size.isascii() or not size.isdecimal() or len(size) > 5 or int(size) > LIMIT):
            return self.reply(413, {"error": "请求长度无效或超限。"})
        try:
            raw = self.rfile.read(int(size))
            if len(raw) != int(size):
                raise ValueError
            messages, allowed = build_prompt(json.loads(raw.decode("utf-8")))
        except (ValueError, TypeError, KeyError, RecursionError, OverflowError, OSError):
            return self.reply(400, {"error": "请检查研判摘要字段和工具记录。"})
        try:
            schema = {"type": "object", "additionalProperties": False,
                      "properties": {"action": {"type": "string", "enum": allowed},
                                     "reason": {"type": "string"}},
                      "required": ["action", "reason"]}
            answer = ollama({"model": MODEL, "messages": messages, "stream": False,
                             "think": False, "format": schema,
                             "options": {"temperature": 0, "num_predict": 256}})
            if answer.get("model") != MODEL:
                return self.reply(502, {"error": "本机模型响应缺少模型标识或与请求不符，已停止复核。"})
            result = decision(answer["message"]["content"], allowed)
        except TimeoutError:
            return self.reply(504, {"error": "本机模型超时，请稍后重试。"})
        except (OSError, http.client.HTTPException):
            return self.reply(503, {"error": "本机模型不可用，请检查 Ollama 和 qwen3:4b。"})
        except (ValueError, TypeError, KeyError, RecursionError):
            return self.reply(502, {"error": "本机模型返回的 JSON 或工具选择无效，请重试。"})
        self.reply(200, result)

    def serve(self, body):
        if self.headers.get_all("Host") != [HOST]:
            return self.send_error(403)
        # 仅允许目录下的单个文件名，拒绝编码分隔符、盘符、数据流及链接。
        path = unquote(self.path.partition("?")[0])
        name = "index.html" if path == "/" else path[1:]
        if (not path.startswith("/") or not name or any(c in name for c in "/\\:\0")
                or name.startswith(".") or name.endswith((" ", "."))):
            return self.send_error(404)
        file = ROOT / name
        mime = TYPES.get(file.suffix.lower())
        try:
            if not mime or not file.is_file() or file.resolve() != file:
                return self.send_error(404)
            stream = file.open("rb")
        except (OSError, ValueError, RuntimeError):
            return self.send_error(404)
        with stream:
            self.send_response(200)
            self.send_header("Content-Type", mime)
            self.send_header("Content-Length", str(os.fstat(stream.fileno()).st_size))
            self.send_header("X-Street-Flow", SERVICE_ID)
            self.send_header("Cache-Control", "no-cache")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("Cross-Origin-Resource-Policy", "same-origin")
            self.send_header("Referrer-Policy", "no-referrer")
            self.send_header("Content-Security-Policy",
                "default-src 'self'; connect-src 'self' blob:; worker-src 'self' blob:; "
                "script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline' blob:; "
                "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; "
                "frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'")
            self.end_headers()
            if body:
                shutil.copyfileobj(stream, self.wfile)


class LocalServer(ThreadingHTTPServer):
    allow_reuse_address = False

    def handle_error(self, request, client_address):
        # 页面刷新、中途取消下载等连接中断不输出请求日志。
        pass


def same_service():
    conn = http.client.HTTPConnection(*ADDRESS, timeout=2)
    try:
        conn.request("GET", "/")
        response = conn.getresponse()
        if response.status != 200 or response.getheader("X-Street-Flow") != SERVICE_ID:
            return False
        expected = (ROOT / "index.html").read_bytes()
        return response.read(len(expected) + 1) == expected
    except (OSError, http.client.HTTPException, ValueError):
        return False
    finally:
        conn.close()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--open", action="store_true", help="打开默认浏览器")
    args = parser.parse_args()
    if not (ROOT / "index.html").is_file() or ROOT.resolve() != ROOT:
        raise SystemExit("找不到正式版网页，请完整解压离线包后重试。")
    try:
        server = LocalServer(ADDRESS, Handler)
    except OSError as exc:
        if not same_service():
            raise SystemExit(f"无法启动 {URL}，请检查端口占用或系统限制。\n{exc}") from None
        print(f"本目录的服务已在运行，请访问 {URL}")
        if args.open:
            webbrowser.open(URL)
        return
    with server:
        print(f"街区客流研判已启动，请访问 {URL}\n请保留此窗口，按 Ctrl+C 关闭服务。", flush=True)
        if args.open:
            webbrowser.open(URL)
        server.serve_forever()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        pass
