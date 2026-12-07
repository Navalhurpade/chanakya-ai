# Drive-level disk usage
Write-Output "=== Drive Summary ==="
Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' |
  Select-Object DeviceID,
    @{n='TotalGB';e={[math]::Round($_.Size/1GB,2)}},
    @{n='UsedGB';e={[math]::Round(($_.Size - $_.FreeSpace)/1GB,2)}},
    @{n='FreeGB';e={[math]::Round($_.FreeSpace/1GB,2)}},
    @{n='UsedPct';e={[math]::Round(100*($_.Size - $_.FreeSpace)/$_.Size,1)}} |
  Format-Table -AutoSize

# Top-level folder sizes on the user profile (can take a moment)
Write-Output "=== Top-Level Folder Sizes: C:\Users\naval ==="
$homePath = [Environment]::GetFolderPath('UserProfile')
Get-ChildItem -LiteralPath $homePath -Force -Directory -ErrorAction SilentlyContinue |
  ForEach-Object {
    $size = (Get-ChildItem -LiteralPath $_.FullName -Recurse -File -Force -ErrorAction SilentlyContinue |
             Measure-Object -Property Length -Sum).Sum
    [PSCustomObject]@{
      Folder = $_.Name
      SizeGB = [math]::Round($size/1GB, 2)
    }
  } |
  Sort-Object SizeGB -Descending |
  Format-Table -AutoSize
