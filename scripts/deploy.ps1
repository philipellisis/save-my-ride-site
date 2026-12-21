<#
.SYNOPSIS
  Builds and deploys the Save My Ride backend (SAM) and frontend (Angular -> S3/CloudFront).

.PARAMETER SkipBackend
  Skip `sam build`/`sam deploy` and only rebuild + republish the frontend
  (useful after a pure UI change, when the backend stack hasn't changed).

.PARAMETER NoConfirm
  Deploy the backend changeset without asking "y" first. Used by the GitHub Actions deploy
  (.github/workflows/deploy.yml), where nobody can type it.
#>
param(
  [switch]$SkipBackend,
  [switch]$NoConfirm
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root

$stackName = "savemyride-website"

if (-not $SkipBackend) {
  Write-Host "==> sam build" -ForegroundColor Cyan
  sam build
  if ($LASTEXITCODE -ne 0) { throw "sam build failed" }

  # NoEcho parameters (secrets) are deliberately left out of samconfig.toml, which is committed
  # to git - sam never reads .env/env.json on its own, so pull them from .env here and pass them
  # explicitly. We only override the values .env actually owns (Airtable base/table/key, Discord
  # webhook) and deliberately leave BedrockModelId/DomainName/WwwDomainName out of the override
  # string entirely - CloudFormation keeps a stack's previous value for any parameter that isn't
  # explicitly passed, so those stay whatever samconfig.toml's last guided deploy set them to.
  # (Earlier versions of this script tried to scrape samconfig.toml's parameter_overrides string
  # to preserve those three, but that string stores each value backslash-quote-escaped for TOML,
  # e.g. AirtableBaseId=\"...\", and a naive regex split on that garbled the values - notably
  # feeding "AirtableApiKey=..." into AirtableBaseId. Don't reintroduce that.)

  # .env key -> template parameter. All required; the membership values match the Auto Work Portal's Settings.
  $requiredParams = [ordered]@{
    'AIRTABLE_API_KEY'                = 'AirtableApiKey'
    'AIRTABLE_AUTOWORK_BASE_ID'       = 'AirtableBaseId'
    'AIRTABLE_AUTOWORK_TABLE_ID'      = 'AirtableTableId'
    'AIRTABLE_SUBSCRIPTIONS_TABLE_ID' = 'AirtableSubscriptionsTableId'
    'SQUARE_ACCESS_TOKEN'             = 'SquareAccessToken'
    'SQUARE_APPLICATION_ID'           = 'SquareApplicationId'
    'SQUARE_SUBSCRIPTION_PLAN_ID'     = 'SquareSubscriptionPlanId'
    'SALES_TAX_RATE'                  = 'SalesTaxRate'
  }
  # Optional: left out of the overrides when unset, so the template default applies.
  $optionalParams = [ordered]@{
    'SQUARE_ENVIRONMENT'      = 'SquareEnvironment'
    'SUBSCRIPTION_SIGNUP_FEE' = 'SubscriptionSignupFee'
  }

  # Values come from .env when it exists. Without one (the GitHub Actions deploy, which gets each
  # value from its own repo secret), they're read from environment variables of the same names.
  $envFile = Join-Path $root ".env"
  $envVars = @{}
  if (Test-Path $envFile) {
    $source = ".env"
    Get-Content $envFile | ForEach-Object {
      if ($_ -match '^\s*([A-Z_][A-Z0-9_]*)\s*=\s*"?([^"]*)"?\s*$') {
        $envVars[$Matches[1]] = $Matches[2]
      }
    }
  } else {
    $source = "the environment (no .env found)"
    foreach ($key in @($requiredParams.Keys) + @($optionalParams.Keys) + 'DISCORD_WEBHOOK_URL') {
      $value = [Environment]::GetEnvironmentVariable($key)
      if ($value) { $envVars[$key] = $value }
    }
  }
  Write-Host "  Reading Airtable/Square/Discord settings from $source"

  $overrides = @()
  foreach ($key in $requiredParams.Keys) {
    if (-not $envVars.ContainsKey($key) -or -not $envVars[$key]) { throw "$key missing/empty in $source" }
    $overrides += "$($requiredParams[$key])=`"$($envVars[$key])`""
  }
  foreach ($key in $optionalParams.Keys) {
    if ($envVars.ContainsKey($key) -and $envVars[$key]) {
      $overrides += "$($optionalParams[$key])=`"$($envVars[$key])`""
    }
  }
  if ($envVars.ContainsKey('DISCORD_WEBHOOK_URL') -and $envVars['DISCORD_WEBHOOK_URL']) {
    $overrides += "DiscordWebhookUrl=`"$($envVars['DISCORD_WEBHOOK_URL'])`""
  } else {
    Write-Host "  (DISCORD_WEBHOOK_URL not set in $source - job notifications will be disabled)" -ForegroundColor Yellow
  }

  Write-Host "==> sam deploy" -ForegroundColor Cyan
  # --no-fail-on-empty-changeset: sam deploy otherwise exits non-zero when there's nothing new
  # to deploy at the infrastructure level, which would wrongly abort this script before it ever
  # gets to building/uploading the frontend (a legitimate, common case for a frontend-only change).
  $deployArgs = @('--no-fail-on-empty-changeset', '--parameter-overrides', ($overrides -join ' '))
  if ($NoConfirm) { $deployArgs = @('--no-confirm-changeset') + $deployArgs }
  sam deploy @deployArgs
  if ($LASTEXITCODE -ne 0) { throw "sam deploy failed" }
}

Write-Host "==> Reading stack outputs" -ForegroundColor Cyan
$outputsJson = aws cloudformation describe-stacks --stack-name $stackName --query "Stacks[0].Outputs" --output json
if ($LASTEXITCODE -ne 0) { throw "Failed to read stack outputs. Has the stack been deployed yet?" }
$outputs = $outputsJson | ConvertFrom-Json

function Get-Output($key) {
  ($outputs | Where-Object { $_.OutputKey -eq $key }).OutputValue
}

$apiUrl = Get-Output "ApiUrl"
$bucket = Get-Output "SiteBucketName"
$distributionId = Get-Output "CloudFrontDistributionId"
$cloudFrontDomain = Get-Output "CloudFrontDomainName"

Write-Host "API URL:      $apiUrl"
Write-Host "Site bucket:  $bucket"
Write-Host "Distribution: $distributionId"

Write-Host "==> Building Angular app (production)" -ForegroundColor Cyan
Push-Location (Join-Path $root "frontend")
try {
  npm run build -- --configuration production
  if ($LASTEXITCODE -ne 0) { throw "Angular build failed" }
} finally {
  Pop-Location
}

$distDir = Join-Path $root "frontend/dist/frontend/browser"

Write-Host "==> Writing production runtime config" -ForegroundColor Cyan
@{ apiBaseUrl = $apiUrl } | ConvertTo-Json | Set-Content -Path (Join-Path $distDir "config.json") -Encoding utf8

Write-Host "==> Syncing to s3://$bucket" -ForegroundColor Cyan
aws s3 sync $distDir "s3://$bucket" --delete
if ($LASTEXITCODE -ne 0) { throw "s3 sync failed" }

Write-Host "==> Invalidating CloudFront cache" -ForegroundColor Cyan
aws cloudfront create-invalidation --distribution-id $distributionId --paths "/*" | Out-Null
if ($LASTEXITCODE -ne 0) { throw "CloudFront invalidation failed" }

Write-Host ""
Write-Host "Deploy complete." -ForegroundColor Green
Write-Host "CloudFront domain: $cloudFrontDomain"
Write-Host "Once Cloudflare DNS points at that domain (see DEPLOYMENT.md), the site is live at https://save-my-ride.com"
