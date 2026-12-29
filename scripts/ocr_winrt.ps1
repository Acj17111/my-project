# ocr_winrt.ps1
# OCR images in -Dir using Windows.Media.Ocr (WinRT), prints recognized text to stdout.
#
# Side effects declaration:
#   - Read-only: opens *.png under -Dir for reading, prints OCR text; writes no files.
#   - Does not modify docs/, data/, logs/, registry, or any process.
#   Scope: local files under -Dir (default D:\workbuddy\2026-11-13-19-31-51\tmp_ocr), *.png only.
#   Restore: none needed (read-only).

param([string]$Dir = "D:\workbuddy\2026-11-13-19-31-51\tmp_ocr")

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.RandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Media.Ocr, ContentType = WindowsRuntime] | Out-Null
[Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime] | Out-Null

$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]

function Await($WinRtTask, $ResultType) {
    $asTask = $asTaskGeneric.MakeGenericMethod($ResultType)
    $netTask = $asTask.Invoke($null, @($WinRtTask))
    $netTask.Wait(-1) | Out-Null
    return $netTask.Result
}

Write-Output "=== Available OCR languages ==="
foreach ($lang in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
    Write-Output ("  " + $lang.LanguageTag)
}

$engine = $null
$langTag = $null
foreach ($l in [Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages) {
    if ($l.LanguageTag -like "zh*") { $langTag = $l.LanguageTag; break }
}
if ($null -ne $langTag) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage([Windows.Globalization.Language]::new($langTag))
}
if ($null -eq $engine) {
    $engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromUserProfileLanguages()
}
if ($null -eq $engine) {
    Write-Output "NO OCR ENGINE AVAILABLE"
    exit 1
}
Write-Output ("Using language: " + $engine.RecognizerLanguage.LanguageTag)

$files = Get-ChildItem -LiteralPath $Dir -Filter *.png | Sort-Object Name
foreach ($f in $files) {
    Write-Output ""
    Write-Output ("===== FILE: " + $f.Name + " =====")
    $sf = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($f.FullName)) ([Windows.Storage.StorageFile])
    $stream = Await ($sf.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
    $decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
    $bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
    $result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
    Write-Output $result.Text
    $bitmap.Dispose()
    $stream.Dispose()
}
