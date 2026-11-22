# README screenshot: `rstcli doctor --offline`. The last frame of the recording becomes doctor.png.
Source demo/common.tape
Set Width 1400
Set Height 760
Output out/doctor.gif

Hide
Type "source demo/setup.sh" Enter
Wait+Screen /demo-ready/
Type "clear" Enter
Sleep 500ms
Show

Type "rstcli doctor --offline" Enter
Wait+Screen /没有问题|个问题|全部检查通过/
Sleep 2s
