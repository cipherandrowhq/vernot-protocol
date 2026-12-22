"""Formant's Agent SDK against a stand-in agent built from Formant's own protocol files."""
import queue
import time
from concurrent import futures

import grpc
from common import Run, count, expect, finish, together
from formant.protos.agent.v1 import agent_pb2 as a, agent_pb2_grpc as g
from formant.protos.model.v1 import commands_pb2 as c
from formant.sdk.agent.v1 import Client

from vernot_evidence.formant import attach

GONE = object()


class Agent(g.AgentServicer):
    def __init__(self):
        self.commands, self.got, self.throttle = queue.Queue(), [], False

    def PostData(self, r, x):
        if self.throttle:
            x.abort(grpc.StatusCode.RESOURCE_EXHAUSTED, "telemetry datapoint throttle")
        self.got.append(r)
        return a.PostDataResponse()

    def PostDataMulti(self, r, x):
        self.got += list(r.datapoints)
        return a.PostDataMultiResponse()

    def CreateEvent(self, r, x): return a.CreateEventResponse()
    def GetApplicationConfiguration(self, r, x): return a.GetApplicationConfigurationResponse()
    def SendCommandResponse(self, r, x): return a.SendCommandResponseResponse()
    def GetCommandRequest(self, r, x): return a.GetCommandRequestResponse(request=c.CommandRequest(id="u1", command="dock"))

    def GetCommandRequestStream(self, r, x):
        while x.is_active():
            try:
                m = self.commands.get(timeout=0.05)
            except queue.Empty:
                continue
            if m is GONE:
                x.abort(grpc.StatusCode.UNAVAILABLE, "agent gone")
            yield a.GetCommandRequestStreamResponse(request=m)


def serve(agent, port=0):
    s = grpc.server(futures.ThreadPoolExecutor(8))
    g.add_AgentServicer_to_server(agent, s)
    port = s.add_insecure_port(f"127.0.0.1:{port}")
    s.start()
    return s, port


def scenario(name):
    agent, run, got = Agent(), Run("robot"), []
    server, port = serve(agent)
    client = Client(agent_url=f"127.0.0.1:{port}", enable_logging=False, ignore_throttled=True, ignore_unavailable=True)
    tap = attach(client, run.rec, operator="ops", keep=run.mcap)

    def on_command(req):
        got.append(req.command)
        if name == "callback dies" and req.command == "c1":
            raise RuntimeError("a bug in the robot's code (expected in this test)")
        client.send_command_response(req.id, True)

    def command(i):
        agent.commands.put(c.CommandRequest(id=str(i), command=f"c{i}", text="go"))
        time.sleep(0.15)

    client.register_command_request_callback(on_command)
    time.sleep(0.3)
    for i in range(10):
        client.post_numeric("battery.level", 90 - i)
        client.post_text("log", f"line {i}")
    client.post_data_multi([client.prepare_numeric("speed", 1.0), client.prepare_numeric("speed", 2.0)])
    client.create_event("started")
    client.get_command_request()
    for i in range(3):
        command(i)
    if name == "throttled":
        agent.throttle = True
        client.post_numeric("battery.level", 1)
    if name == "stream drops":
        agent.commands.put(GONE)
        time.sleep(0.5)
        command(9)
    if name == "agent restarts":
        server.stop(0)
        time.sleep(0.6)
        server, _ = serve(agent, port)
        time.sleep(2)
        command(9)
    if name == "unregistered":
        client.unregister_command_request_callback(on_command)
    time.sleep(0.3)
    r = run.report()
    server.stop(0)
    lost = {"stream drops": "stream_lost", "agent restarts": "stream_lost", "callback dies": "reader_stopped"}.get(name)
    expect(f"{name}: {'incomplete' if lost else 'complete'}", (r.status, r.loss_unknown) == (("incomplete", {"formant:command": lost}) if lost else ("complete", {})), r.loss_unknown or "")
    expect(f"{name}: every datapoint and command", count(r, "formant/battery.level") + count(r, "formant/log") + count(r, "formant/speed") == 22 + (name == "throttled")
           and count(r, "formant:command") == len(got) + 1 and len(run.decisions()) == len(got) + 1, got)
    expect(f"{name}: kept payloads match", run.payload_problems(r) == [] and tap.errors == 0 and count(r, "formant:refused") == (name == "throttled"))


together([(scenario, (n,)) for n in ("normal", "throttled", "stream drops", "agent restarts", "unregistered", "callback dies")])
finish()
