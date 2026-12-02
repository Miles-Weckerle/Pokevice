param(
  [string]$Only = '',          # comma-separated slugs to scrape instead of the whole roster
  [switch]$DryRun,             # scrape + validate but don't write files
  [switch]$Verbose2,           # print a field-level diff for every changed existing entry
  [int]$DelayMs = 250
)
# Scrapes https://pokebase.app/pokemon-champions into pokebase-dex.json / pokebase-dex.data.js.
# Works on Windows PowerShell 5.1 and PowerShell 7. Existing entries are replaced per-slug, never wholesale.
$ErrorActionPreference = 'Stop'
$dir = Split-Path -Parent $MyInvocation.MyCommand.Path
$jsonPath = Join-Path $dir 'pokebase-dex.json'
$jsPath = Join-Path $dir 'pokebase-dex.data.js'
$usageJsonPath = Join-Path $dir 'pokebase-usage.json'
$usageJsPath = Join-Path $dir 'pokebase-usage.data.js'
$ua ='Mozilla/5.0 (compatible; PokeviceDataRefresh/1.0)'
$utf8Bom = New-Object System.Text.UTF8Encoding($true)

function Get-Page($url) {
  for ($try = 1; $try -le 3; $try++) {
    try { return (Invoke-WebRequest -Uri $url -UseBasicParsing -UserAgent $ua -TimeoutSec 60).Content }
    catch { if ($try -eq 3) { throw }; Start-Sleep -Seconds (2 * $try) }
  }
}
function Decode($s) { [System.Net.WebUtility]::HtmlDecode($s).Replace([string][char]0x2019, "'").Trim() }

# slug -> existing one-line JSON entry (file layout: one entry per line)
$existing = [ordered]@{}
foreach ($l in (Get-Content $jsonPath -Encoding UTF8)) {
  $m = [regex]::Match($l, '^"([a-z0-9-]+)":\s*(\{.*\})\s*,?\s*$')
  if ($m.Success) { $existing[$m.Groups[1].Value] = $m.Groups[2].Value }
}
"Existing entries: $($existing.Count)"
$existingUsage = [ordered]@{}
if (Test-Path $usageJsonPath) {
  foreach ($l in (Get-Content $usageJsonPath -Encoding UTF8)) {
    $m = [regex]::Match($l, '^"([a-z0-9-]+)":\s*(\{.*\})\s*,?\s*$')
    if ($m.Success) { $existingUsage[$m.Groups[1].Value] = $m.Groups[2].Value }
  }
}
"Existing usage entries: $($existingUsage.Count)"

function Get-HiddenFlags($slug, $abilityNames) {
  # existing flag by ability name wins; otherwise PokeAPI; otherwise "last of three is hidden"
  $flags = @{}
  if ($existing.Contains($slug)) {
    foreach ($m in [regex]::Matches($existing[$slug], '\{"name":"([^"]+)","isHidden":(true|false)\}')) { $flags[$m.Groups[1].Value] = ($m.Groups[2].Value -eq 'true') }
  }
  if (($abilityNames | Where-Object { -not $flags.ContainsKey($_) }).Count -eq 0) { return $flags }
  try {
    $raw = (Invoke-WebRequest -Uri "https://pokeapi.co/api/v2/pokemon/$slug" -UseBasicParsing -TimeoutSec 30).Content
    foreach ($m in [regex]::Matches($raw, '"ability":\{"name":"([a-z0-9-]+)"[^}]*\},"is_hidden":(true|false)')) {
      $disp = (($m.Groups[1].Value -split '-' | ForEach-Object { if ($_) { $_.Substring(0,1).ToUpper() + $_.Substring(1) } }) -join ' ')
      foreach ($n in $abilityNames) { if (-not $flags.ContainsKey($n) -and ($n -replace '[^A-Za-z0-9]','').ToLower() -eq ($m.Groups[1].Value -replace '-','')) { $flags[$n] = ($m.Groups[2].Value -eq 'true') } }
    }
  } catch { }
  for ($i = 0; $i -lt $abilityNames.Count; $i++) {
    if (-not $flags.ContainsKey($abilityNames[$i])) { $flags[$abilityNames[$i]] = ($abilityNames.Count -eq 3 -and $i -eq 2) }
  }
  return $flags
}

function Parse-Entry($slug) {
  $html = Get-Page "https://pokebase.app/pokemon-champions/pokemon/$slug"
  $u = $html.Replace('\"', '"')
  $name = Decode ([regex]::Match($html, '<h1[^>]*>([^<]+)</h1>').Groups[1].Value)
  if (-not $name) { throw 'no <h1>' }

  $typeBlock = [regex]::Match($html, 'aria-label="Types">(.*?)</ul>').Groups[1].Value
  $types = @([regex]::Matches($typeBlock, '<span class="pt-px">([^<]+)</span>') | ForEach-Object { Decode $_.Groups[1].Value })
  if ($types.Count -lt 1 -or $types.Count -gt 2) { throw "bad types ($($types.Count))" }

  $stats = [ordered]@{}
  foreach ($pair in @(@('HP','hp'),@('Atk','attack'),@('Def','defense'),@('SpA','specialAttack'),@('SpD','specialDefense'),@('Spe','speed'))) {
    $m = [regex]::Match($html, '>' + $pair[0] + '</th><td[^>]*>(\d+)</td>')
    if (-not $m.Success) { throw "missing stat $($pair[0])" }
    $stats[$pair[1]] = [int]$m.Groups[1].Value
  }

  $abBlock = [regex]::Match($html, 'aria-label="Abilities">(.*?)</ul>').Groups[1].Value
  $abNames = @([regex]::Matches($abBlock, 'href="/pokemon-champions/abilities/[a-z0-9-]+"[^>]*>([^<]+)</a>') | ForEach-Object { Decode $_.Groups[1].Value })
  if ($abNames.Count -lt 1) { throw 'no abilities' }
  $flags = Get-HiddenFlags $slug $abNames
  $abilities = @($abNames | ForEach-Object { [ordered]@{ name = $_; isHidden = ($abNames.Count -gt 1 -and [bool]$flags[$_]) } })

  $moveSet = New-Object 'System.Collections.Generic.HashSet[string]'
  foreach ($m in [regex]::Matches($u, '\{"name":"([^"]+)","slug":"[a-z0-9-]+","type":\{')) { [void]$moveSet.Add((Decode $m.Groups[1].Value)) }
  $declared = [regex]::Match($html, '(\d+)(?:<!--[^>]*-->|\s)*moves?(?:<!--[^>]*-->|\s)*it can learn')
  if (-not $declared.Success) { throw 'no declared move count' }
  if ($moveSet.Count -ne [int]$declared.Groups[1].Value) { throw "move count mismatch: found $($moveSet.Count), page says $($declared.Groups[1].Value)" }
  $moves = [string[]]$moveSet
  [Array]::Sort($moves, [StringComparer]::OrdinalIgnoreCase)

  $obj = [ordered]@{ displayName = $name; types = $types; stats = $stats; abilities = $abilities; moves = $moves }
  $dexJson = (($obj | ConvertTo-Json -Compress -Depth 6).Replace(([string][char]92 + 'u0027'), [string][char]39))
  return [pscustomobject]@{ dex = $dexJson; usage = (Get-Usage $u $name) }
}

# ---------- item catalog (one page lists every item) ----------
function Get-ItemCatalog {
  $html = Get-Page 'https://pokebase.app/pokemon-champions/items'
  $u = $html.Replace('\"', '"')
  $cats = @{ 'held-item' = 'Held Item'; 'berry' = 'Berry'; 'mega-evolution' = 'Mega Evolution' }
  $out = [ordered]@{}
  foreach ($m in [regex]::Matches($u, '\{"id":"[0-9a-f]{24}","name":"([^"]+)","slug":"([a-z0-9-]+)","description":"((?:[^"\\]|\\.)*)","iconUrl":"[^"]*","iconSize":\d+,"pocket":"([a-z-]+)"')) {
    $slug = $m.Groups[2].Value; if ($out.Contains($slug)) { continue }
    $pocket = $m.Groups[4].Value
    $cat = if ($cats.ContainsKey($pocket)) { $cats[$pocket] } else { (($pocket -split '-' | ForEach-Object { if ($_) { $_.Substring(0, 1).ToUpper() + $_.Substring(1) } }) -join ' ') }
    $out[$slug] = [ordered]@{ displayName = (Decode $m.Groups[1].Value); category = $cat; effect = (Decode ($m.Groups[3].Value.Replace('\n', ' '))) }
  }
  return $out
}

# ---------- ranked-ladder usage (same page, no extra requests) ----------
$inv = [System.Globalization.CultureInfo]::InvariantCulture
function Fmt-Pct($s) { [string]::Format($inv, '{0}%', [double]::Parse($s, $inv)) }
$statLabel = @{ hp = 'HP'; attack = 'Attack'; defense = 'Defense'; specialAttack = 'Sp. Atk'; specialDefense = 'Sp. Def'; speed = 'Speed' }

function Get-ArrayText($text, $key) {
  $i = $text.IndexOf('"' + $key + '":['); if ($i -lt 0) { return '' }
  $k = $text.IndexOf('[', $i); $depth = 0
  for ($c = $k; $c -lt $text.Length; $c++) {
    $ch = $text[$c]
    if ($ch -eq '[') { $depth++ } elseif ($ch -eq ']') { $depth--; if ($depth -eq 0) { return $text.Substring($k, $c - $k + 1) } }
  }
  return ''
}
function Get-NamedPcts($arrText, $limit) {
  $out = @()
  foreach ($m in [regex]::Matches($arrText, '"name":"([^"]+)","slug":"[^"]*","percent":([0-9.]+)')) {
    $out += [ordered]@{ name = (Decode $m.Groups[1].Value); pct = (Fmt-Pct $m.Groups[2].Value) }
    if ($out.Count -ge $limit) { break }
  }
  return ,$out
}

# One format's block, from one ladder entry's text.
function Get-FormatUsage($e) {
  $moves = Get-NamedPcts (Get-ArrayText $e 'moves') 12
  $items = Get-NamedPcts (Get-ArrayText $e 'items') 12
  $abilities = Get-NamedPcts (Get-ArrayText $e 'abilities') 6
  if (-not $moves.Count -and -not $items.Count) { return $null }
  $natures = @()
  foreach ($m in [regex]::Matches((Get-ArrayText $e 'natures'), '"name":"([^"]+)","percent":([0-9.]+)(?:,"incStat":(?:"([a-zA-Z]+)"|null),"decStat":(?:"([a-zA-Z]+)"|null))?')) {
    $up = if ($m.Groups[3].Success) { $statLabel[$m.Groups[3].Value] } else { $null }
    $down = if ($m.Groups[4].Success) { $statLabel[$m.Groups[4].Value] } else { $null }
    $natures += [ordered]@{ name = $m.Groups[1].Value; pct = (Fmt-Pct $m.Groups[2].Value); up = $up; down = $down }
    if ($natures.Count -ge 10) { break }
  }
  $spreads = @()
  foreach ($m in [regex]::Matches((Get-ArrayText $e 'statSpreads'), '"values":\{"hp":(\d+),"attack":(\d+),"defense":(\d+),"specialAttack":(\d+),"specialDefense":(\d+),"speed":(\d+)\},"total":\d+,"percent":([0-9.]+)')) {
    $g = $m.Groups
    $spreads += [ordered]@{ pct = (Fmt-Pct $g[7].Value); hp = $g[1].Value; atk = $g[2].Value; def = $g[3].Value; spa = $g[4].Value; spd = $g[5].Value; spe = $g[6].Value }
    if ($spreads.Count -ge 20) { break }
  }
  $mates = @()
  foreach ($m in [regex]::Matches((Get-ArrayText $e 'teammates'), '"name":"([^"]+)","slug":"[a-z0-9-]+"')) {
    $mates += [ordered]@{ name = (Decode $m.Groups[1].Value); pct = '' }
    if ($mates.Count -ge 10) { break }
  }
  return [ordered]@{ moves = $moves; items = $items; teammates = $mates; abilities = $abilities; natures = $natures; evSpreads = $spreads }
}

function Get-Usage($u, $displayName) {
  $j = $u.IndexOf('"initialEntries":['); if ($j -lt 0) { return $null }
  $seasonName = @{}
  foreach ($m in [regex]::Matches($u, '"id":"([0-9a-f]{24})","season":\d+,"name":"[^"]*","shortName":"([^"]+)"')) { $seasonName[$m.Groups[1].Value] = $m.Groups[2].Value }
  $byFormat = @{}; $seasonOf = @{}
  # The page embeds each format's ladder entry twice; the later one is what its own UI displays, so it wins.
  foreach ($part in [regex]::Split($u.Substring($j), '(?=\{"seasonId":")')) {
    $h = [regex]::Match($part, '^\{"seasonId":"([0-9a-f]+)","format":"(singles|doubles)"'); if (-not $h.Success) { continue }
    $byFormat[$h.Groups[2].Value] = $part; $seasonOf[$h.Groups[2].Value] = $h.Groups[1].Value
  }
  $singles = if ($byFormat.ContainsKey('singles')) { Get-FormatUsage $byFormat['singles'] } else { $null }
  $doubles = if ($byFormat.ContainsKey('doubles')) { Get-FormatUsage $byFormat['doubles'] } else { $null }
  if (-not $singles -and -not $doubles) { return $null }
  $sid = if ($seasonOf.ContainsKey('doubles')) { $seasonOf['doubles'] } else { $seasonOf['singles'] }
  $entry = [ordered]@{ displayName = $displayName; source = 'pokebase'; season = $seasonName[$sid]; singles = $singles; doubles = $doubles }
  return (($entry | ConvertTo-Json -Compress -Depth 8).Replace(([string][char]92 + 'u0027'), [string][char]39))
}

# Roster
if ($Only) { $slugs = $Only -split ',' }
else {
  $roster = Get-Page 'https://pokebase.app/pokemon-champions/pokemon'
  # The page only renders the first 100 cards as links ("Show all N" loads the rest client-side), but the full roster is embedded in the page data,
  # so read it from there and use the links only as a fallback. The page also states the real total, which we check against.
  $rosterJson = $roster.Replace('\"', '"')
  $fromData = @([regex]::Matches($rosterJson, '"slug":"([a-z0-9-]+)","dex":\d+') | ForEach-Object { $_.Groups[1].Value })
  $fromLinks = @([regex]::Matches($roster, 'href="/pokemon-champions/pokemon/([a-z0-9-]+)"') | ForEach-Object { $_.Groups[1].Value })
  $slugs = @($fromData + $fromLinks | Select-Object -Unique)
  $declared = [regex]::Match($roster, 'Search (\d+) Pok')
  if ($declared.Success -and $slugs.Count -lt [int]$declared.Groups[1].Value) { throw "roster has $($slugs.Count) slugs but the page says $($declared.Groups[1].Value); refusing to continue" }
  if ($slugs.Count -lt 250) { throw "roster looks wrong ($($slugs.Count) slugs); refusing to continue" }
}
"Roster slugs to scrape: $($slugs.Count)"

$results = [ordered]@{}; $usageResults = [ordered]@{}; $failures = @(); $n = 0
$pending = @($slugs)
# Up to three passes: a network blip (DNS, timeouts) shouldn't sink the run, so anything that failed is retried after a pause.
for ($pass = 1; $pass -le 3 -and $pending.Count -gt 0; $pass++) {
  if ($pass -gt 1) { Write-Host "Pass ${pass}: retrying $($pending.Count) failed page(s) after a pause..."; Start-Sleep -Seconds 45 }
  $failedNow = @(); $failures = @(); $n = 0; $consec = 0
  foreach ($slug in $pending) {
    $n++
    try { $o = Parse-Entry $slug; $results[$slug] = $o.dex; if ($o.usage) { $usageResults[$slug] = $o.usage }; $consec = 0 }
    catch {
      # A permanent redirect (301/308) means the slug is just an alias of another page (e.g. greninja-battle-bond -> greninja): nothing to scrape.
      if ($_.Exception.Message -match '\((301|308)\)') { Write-Host "[$n/$($pending.Count)] skipped alias $slug (page redirects elsewhere)"; $consec = 0; continue }
      $consec++; $failedNow += $slug; $failures += "$slug : $($_.Exception.Message)"
      if ($consec -le 2 -or $pass -eq 3) { Write-Host "[$n/$($pending.Count)] FAIL $slug - $($_.Exception.Message)" }
    }
    if ($n % 50 -eq 0) { Write-Host "[pass $pass  $n/$($pending.Count)] ok so far: $($results.Count)" }
    Start-Sleep -Milliseconds $DelayMs
    # a long unbroken run of failures means the network is down: stop hammering, carry the rest into the next pass
    if ($consec -ge 15) {
      Write-Host 'Network looks down; pausing before the next pass.'
      $rest = @($pending | Select-Object -Skip $n); $failedNow += $rest; $failures += @($rest | ForEach-Object { "$_ : skipped (network down)" })
      break
    }
  }
  $pending = @($failedNow)
}

# Merge + validate
$merged = [ordered]@{}
foreach ($k in $existing.Keys) { $merged[$k] = $existing[$k] }
function Diff-Entry($old, $new) {
  $out = @()
  foreach ($f in 'displayName','types','stats','abilities') {
    $o = [regex]::Match($old, '"' + $f + '":(\[[^\]]*\]|\{[^\}]*\}|"[^"]*")').Groups[1].Value
    $n = [regex]::Match($new, '"' + $f + '":(\[[^\]]*\]|\{[^\}]*\}|"[^"]*")').Groups[1].Value
    if ($o -ne $n) { $out += "$f $o -> $n" }
  }
  $om = @([regex]::Matches([regex]::Match($old, '"moves":\[([^\]]*)\]').Groups[1].Value, '"([^"]+)"') | ForEach-Object { $_.Groups[1].Value })
  $nm = @([regex]::Matches([regex]::Match($new, '"moves":\[([^\]]*)\]').Groups[1].Value, '"([^"]+)"') | ForEach-Object { $_.Groups[1].Value })
  $rm = @($om | Where-Object { $nm -notcontains $_ }); $ad = @($nm | Where-Object { $om -notcontains $_ })
  if ($rm.Count) { $out += "moves removed: $($rm -join ', ')" }
  if ($ad.Count) { $out += "moves added: $($ad -join ', ')" }
  return $out
}
$added = @(); $changed = 0
foreach ($k in $results.Keys) {
  if (-not $merged.Contains($k)) { $added += $k }
  elseif ($merged[$k] -ne $results[$k]) { $changed++; if ($Verbose2) { "  CHANGED ${k}:"; Diff-Entry $merged[$k] $results[$k] | ForEach-Object { "    $_" } } }
  $merged[$k] = $results[$k]
}
$notOnSite = @(); if (-not $Only) { $notOnSite = @($existing.Keys | Where-Object { $slugs -notcontains $_ }) }
if ($notOnSite.Count -gt 10) { throw "$($notOnSite.Count) entries vanished from the roster; refusing to prune ($($notOnSite -join ', '))" }
foreach ($k in $notOnSite) { $merged.Remove($k) }
"Updated: $changed | Added: $($added.Count) ($($added -join ', ')) | Failed: $($failures.Count) | Pruned (no longer on site): $($notOnSite -join ', ')"
if ($failures.Count) { $failures | ForEach-Object { "  FAIL $_" } }

if ($merged.Count -lt [Math]::Floor($existing.Count * 0.9)) { throw 'entry count collapsed; not writing' }
if ($merged.Contains('incineroar') -and $merged['incineroar'] -match '"Knock Off"') { throw 'canary failed: Incineroar has Knock Off; not writing' }
if (-not $Only -and $failures.Count -gt [Math]::Max(5, $slugs.Count * 0.05)) { throw 'too many failures; not writing' }

# Usage: replace per slug, keep earlier data for any slug that failed this run, drop slugs no longer on the roster.
$usageMerged = [ordered]@{}
foreach ($k in $existingUsage.Keys) { $usageMerged[$k] = $existingUsage[$k] }
$usageNew = 0
foreach ($k in $usageResults.Keys) { if (-not $usageMerged.Contains($k)) { $usageNew++ }; $usageMerged[$k] = $usageResults[$k] }
if (-not $Only) { foreach ($k in @($usageMerged.Keys | Where-Object { $slugs -notcontains $_ })) { $usageMerged.Remove($k) } }
"Usage: $($usageResults.Count) from this run ($usageNew new), $($usageMerged.Count) total"
if (-not $Only -and $existingUsage.Count -gt 0 -and $usageMerged.Count -lt [Math]::Floor($existingUsage.Count * 0.9)) { throw 'usage entry count collapsed; not writing' }
if (-not $Only -and $usageResults.Count -lt 100) { throw "only $($usageResults.Count) pages had usage data; the page format may have changed. Not writing." }
if ($usageMerged.Contains('incineroar') -and $usageMerged['incineroar'] -notmatch '"Fake Out"') { throw 'usage canary failed: Incineroar usage has no Fake Out; not writing' }

# Items: a failure here only skips the items file; it must never block the Pokémon/usage data.
$itemCatalog = $null
if (-not $Only) {
  try {
    $itemCatalog = Get-ItemCatalog
    foreach ($req in 'focus-sash', 'sitrus-berry', 'life-orb', 'choice-scarf') { if (-not $itemCatalog.Contains($req)) { throw "canary item '$req' missing" } }
    if ($itemCatalog.Count -lt 120) { throw "only $($itemCatalog.Count) items parsed" }
    "Items: $($itemCatalog.Count) parsed"
  } catch { Write-Host "Items skipped: $($_.Exception.Message)"; $itemCatalog = $null }
}
if ($DryRun) { 'Dry run: nothing written.'; return }

$lines = @($merged.Keys | ForEach-Object { '"' + $_ + '": ' + $merged[$_] })
$json = "{`n" + ($lines -join ",`n") + "`n}`n"
[System.IO.File]::WriteAllText($jsonPath, $json, (New-Object System.Text.UTF8Encoding($false)))
$js = 'window.CHAMPIONS_DEX_DATA = ' + ($json.TrimEnd() -replace "`n", ' ') + ' ;'
[System.IO.File]::WriteAllText($jsPath, $js, $utf8Bom)
"Wrote $($merged.Count) entries."

$usageLines = @($usageMerged.Keys | ForEach-Object { '"' + $_ + '": ' + $usageMerged[$_] })
$usageJson = "{`n" + ($usageLines -join ",`n") + "`n}`n"
[System.IO.File]::WriteAllText($usageJsonPath, $usageJson, (New-Object System.Text.UTF8Encoding($false)))
[System.IO.File]::WriteAllText($usageJsPath, ('window.POKEBASE_USAGE_DATA = ' + ($usageJson.TrimEnd() -replace "`n", ' ') + ' ;'), $utf8Bom)
"Wrote $($usageMerged.Count) usage entries."

if ($itemCatalog) {
  $itemsJs = 'window.CHAMPIONS_ITEMS_DATA = ' + (($itemCatalog | ConvertTo-Json -Compress -Depth 4).Replace(([string][char]92 + 'u0027'), [string][char]39)) + ';'
  [System.IO.File]::WriteAllText((Join-Path (Split-Path -Parent $dir) 'champions-items.data.js'), $itemsJs, $utf8Bom)
  "Wrote $($itemCatalog.Count) items."
}
