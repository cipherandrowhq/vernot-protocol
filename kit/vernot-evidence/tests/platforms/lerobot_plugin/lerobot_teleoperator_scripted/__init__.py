"""A LeRobot teleoperator that draws circles, so lerobot-record can run with nobody at the controls."""
import math
from dataclasses import dataclass

from lerobot.teleoperators import Teleoperator, TeleoperatorConfig


@TeleoperatorConfig.register_subclass("scripted")
@dataclass
class ScriptedConfig(TeleoperatorConfig):
    pass


class Scripted(Teleoperator):
    config_class = ScriptedConfig
    name = "scripted"
    action_features = {"agent.x": float, "agent.y": float}
    feedback_features = {}
    is_connected = False
    is_calibrated = True

    def __init__(self, config):
        super().__init__(config)
        self.k = 0

    def connect(self, calibrate=True):
        self.is_connected = True

    def disconnect(self):
        self.is_connected = False

    def get_action(self):
        self.k += 1
        return {"agent.x": 256 + 100 * math.sin(self.k / 7), "agent.y": 256 + 100 * math.cos(self.k / 7)}

    def calibrate(self): ...
    def configure(self): ...
    def send_feedback(self, feedback): ...
