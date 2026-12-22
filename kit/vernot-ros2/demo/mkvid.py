# SPDX-License-Identifier: Apache-2.0
import subprocess
B='/usr/share/fonts/opentype/inter/Inter-Bold.otf'; R='/usr/share/fonts/opentype/inter/Inter-Regular.otf'
rec=float(open('rec_start').read()); base=1796388000; start=2.6
steps=[(934.2,"Operator signs: drive forward","RUNS","0x22c55e"),
       (938.3,"Same command, replayed","REFUSED: replay","0xef4444"),
       (942.3,"Another fleet key: spin","REFUSED: sender not allowed","0xef4444"),
       (946.3,"Unknown key: drive forward","REFUSED: unknown key","0xef4444"),
       (950.3,"Signed command altered in transit","REFUSED: bad signature","0xef4444"),
       (954.3,"Operator signs: turn left","RUNS","0x22c55e")]
f=["crop=1280:616:0:80","drawbox=x=0:y=0:w=150:h=112:color=0x1b1b1f:t=fill","drawbox=x=0:y=0:w=iw:h=112:color=0x111827@0.82:t=fill"]
for end,line,verdict,col in steps:
    t0=base+end-4-rec-start; en=f"enable='between(t,{t0:.2f},{t0+4:.2f})'"
    f.append(f"drawtext=fontfile={R}:text='{line.replace(":", r"\:")}':fontcolor=white:fontsize=30:x=32:y=20:{en}")
    f.append(f"drawtext=fontfile={B}:text='{verdict.replace(":", r"\:")}':fontcolor={col}:fontsize=38:x=32:y=60:{en}")
f.append(f"drawtext=fontfile={R}:text='e-puck in Webots, ROS 2 Jazzy':fontcolor=white@0.85:fontsize=20:x=w-tw-28:y=24")
f.append(f"drawtext=fontfile={B}:text='VERNOT signed commands':fontcolor=white:fontsize=24:x=w-tw-28:y=60")
tf=base+steps[0][0]-4-rec-start
f.append(f"drawtext=fontfile={B}:text='Only commands the operator signs move this robot':fontcolor=white:fontsize=32:x=32:y=40:enable='lt(t,{tf:.2f})'")
subprocess.run(["ffmpeg","-loglevel","error","-y","-ss",str(start),"-i","raw.mp4","-t","27.5","-vf",",".join(f),"-c:v","libx264","-preset","slow","-crf","22","-pix_fmt","yuv420p","-movflags","+faststart","vernot-epuck-demo.mp4"],check=True)
