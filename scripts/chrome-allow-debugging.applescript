-- Clicks Chrome's "Allow remote debugging?" sheet. Copied from browser_harness/macos.py
-- (v0.1.16) but limited to Google Chrome: upstream loops 17 browser names and
-- each missing one hangs System Events ~10s here, so mac-approve times out.
using terms from application "System Events"
    on hasApprovalHeading(nodeRef)
        try
            if (role of nodeRef as text) is "AXHeading" and ¬
                (name of nodeRef as text) is "Allow remote debugging?" then
                return true
            end if
        end try
        try
            repeat with childRef in UI elements of nodeRef
                if my hasApprovalHeading(childRef) then return true
            end repeat
        end try
        return false
    end hasApprovalHeading
    on isApprovalSheet(sheetRef)
        -- Chrome <=152 names the sheet; 153+ leaves the name empty and puts
        -- the title in a child AXHeading.
        try
            if (name of sheetRef as text) is "Allow remote debugging?" then return true
        end try
        return my hasApprovalHeading(sheetRef)
    end isApprovalSheet
    on clickAllow(nodeRef)
        try
            if (role of nodeRef as text) is "AXButton" and ¬
                (description of nodeRef as text) is "Allow" then
                perform action "AXPress" of nodeRef
                return true
            end if
        end try
        try
            repeat with childRef in UI elements of nodeRef
                if my clickAllow(childRef) then return true
            end repeat
        end try
        return false
    end clickAllow
end using terms from

set resultText to "not-found"
set browserNames to {"Google Chrome"}
tell application "System Events"
    repeat with browserName in browserNames
        if resultText is "ready" then exit repeat
        if exists process browserName then
            tell process browserName
                repeat with w in windows
                    try
                        repeat with s in sheets of w
                            if my isApprovalSheet(s) then
                                if my clickAllow(s) then
                                    set resultText to "ready"
                                    exit repeat
                                end if
                            end if
                        end repeat
                    end try
                    if resultText is "ready" then exit repeat
                end repeat
            end tell
        end if
    end repeat
end tell
return resultText
