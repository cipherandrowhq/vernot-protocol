# SPDX-License-Identifier: Apache-2.0
from setuptools import setup

setup(
    name="vernot_ros2",
    version="0.2.0",
    packages=["vernot_ros2"],
    data_files=[
        ("share/ament_index/resource_index/packages", ["resource/vernot_ros2"]),
        ("share/vernot_ros2", ["package.xml"]),
    ],
    install_requires=["setuptools", "vernot"],
    license="Apache-2.0",
    tests_require=["pytest"],
)
