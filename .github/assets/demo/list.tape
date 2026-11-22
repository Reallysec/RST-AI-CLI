# README screenshot: `rstcli list`. The last frame of the recording becomes list.png.
Source demo/common.tape
Set Width 1280
Set Height 600
Output out/list.gif

Hide
Type "source demo/setup.sh" Enter
Wait+Screen /demo-ready/
Type "clear" Enter
Sleep 500ms
Show

Type "rstcli list" Enter
Wait+Screen /不适用/
Sleep 2s
