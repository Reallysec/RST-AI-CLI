# README hero: the interactive picker, the plan, then "No" — nothing is changed.
Source demo/common.tape
Set Width 1280
Set Height 720
Output out/install.gif

Hide
Type "source demo/setup.sh" Enter
Wait+Screen /demo-ready/
Type "clear" Enter
Sleep 500ms
Show

Sleep 500ms
Type "rstcli install" Sleep 400ms Enter
Sleep 2.5s
Down@350ms 2
Sleep 600ms
Space
Sleep 700ms
Down@350ms 7
Sleep 600ms
Space
Sleep 1.2s
Enter
Sleep 2s
Enter
Sleep 3.5s
Type "n" Sleep 400ms Enter
Sleep 3s
