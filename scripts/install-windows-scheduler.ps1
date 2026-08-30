[CmdletBinding(SupportsShouldProcess)]
param(
  [switch]$Uninstall
)

$ErrorActionPreference = "Stop"
$TaskName = "Today Launch Daily Menu Dispatch"
$Repository = "UniM0cha/today-launch"
$WorkflowFile = "daily-menu.yml"
$Ref = "main"

if ($Uninstall) {
  $existingTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  if ($existingTask -and $PSCmdlet.ShouldProcess($TaskName, "Unregister scheduled task")) {
    Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  }
  return
}

if ((Get-TimeZone).Id -ne "Korea Standard Time") {
  throw "The Windows time zone must be Korea Standard Time"
}

$gh = Get-Command gh.exe -ErrorAction Stop
$actionParams = @{
  Execute = $gh.Source
  Argument = "workflow run $WorkflowFile --repo $Repository --ref $Ref"
}
$action = New-ScheduledTaskAction @actionParams

$triggerParams = @{
  Weekly = $true
  WeeksInterval = 1
  DaysOfWeek = @("Monday", "Tuesday", "Wednesday", "Thursday", "Friday")
  At = "07:50"
}
$trigger = New-ScheduledTaskTrigger @triggerParams

$settingsParams = @{
  StartWhenAvailable = $true
  WakeToRun = $true
  RunOnlyIfNetworkAvailable = $true
  ExecutionTimeLimit = (New-TimeSpan -Minutes 2)
  RestartCount = 3
  RestartInterval = (New-TimeSpan -Minutes 5)
  MultipleInstances = "IgnoreNew"
}
$settings = New-ScheduledTaskSettingsSet @settingsParams

# GitHub CLI stores its token in the interactive user's Windows Keyring. The task
# definition survives a reboot and StartWhenAvailable catches a missed start after
# the user logs in, without persisting the Windows account password in this script.
$principalParams = @{
  UserId = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
  LogonType = "Interactive"
  RunLevel = "Limited"
}
$principal = New-ScheduledTaskPrincipal @principalParams

if (-not $PSCmdlet.ShouldProcess($TaskName, "Register weekday 07:50 KST scheduled task")) {
  return
}

$registerParams = @{
  TaskName = $TaskName
  Action = $action
  Trigger = $trigger
  Settings = $settings
  Principal = $principal
  Description = "Triggers the Today Launch GitHub Actions workflow on weekdays at 07:50 KST."
  Force = $true
}
Register-ScheduledTask @registerParams | Out-Null

$registeredTask = Get-ScheduledTask -TaskName $TaskName -ErrorAction Stop
$registeredInfo = Get-ScheduledTaskInfo -TaskName $TaskName -ErrorAction Stop
[pscustomobject]@{
  TaskName = $registeredTask.TaskName
  State = $registeredTask.State.ToString()
  NextRunTime = $registeredInfo.NextRunTime.ToString("o")
  LogonType = $registeredTask.Principal.LogonType.ToString()
  WakeToRun = $registeredTask.Settings.WakeToRun
  StartWhenAvailable = $registeredTask.Settings.StartWhenAvailable
} | ConvertTo-Json -Compress
