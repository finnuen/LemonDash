# LemonDash - icon generator
# Builds extension/icons/icon-{16,32,48,128}.png from tools/icon-source.jpg:
# scans a downscaled copy for the non-white bounding box, crops tight with a
# small padding, keys near-white pixels to transparent (the lemon artwork
# has no near-white interior pixels), and resizes with transparent padding
# to each size. Run by build.ps1 unless -SkipIcons is passed.

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing

$toolsDir = $PSScriptRoot
$projectRoot = Split-Path -Parent $toolsDir
$sourcePath = Join-Path $toolsDir 'icon-source.jpg'
$outDir = Join-Path $projectRoot 'extension\icons'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

if (-not (Test-Path -LiteralPath $sourcePath)) {
    throw "Missing icon source: $sourcePath (expected the lemon artwork JPEG)"
}

$helperSource = @'
using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;

public static class LemonDashIconKeyer
{
    public static bool IsNearWhite(byte b, byte g, byte r)
    {
        return b > 242 && g > 242 && r > 242;
    }

    // Returns {minX, minY, maxX, maxY} of non-near-white pixels, or null.
    public static int[] FindBBox(Bitmap small)
    {
        int minX = small.Width, minY = small.Height, maxX = -1, maxY = -1;
        for (int y = 0; y < small.Height; y++)
        {
            for (int x = 0; x < small.Width; x++)
            {
                System.Drawing.Color c = small.GetPixel(x, y);
                if (!IsNearWhite(c.B, c.G, c.R))
                {
                    if (x < minX) minX = x;
                    if (x > maxX) maxX = x;
                    if (y < minY) minY = y;
                    if (y > maxY) maxY = y;
                }
            }
        }
        if (maxX < 0) return null;
        return new int[] { minX, minY, maxX, maxY };
    }

    public static void KeyWhite(Bitmap bmp)
    {
        BitmapData data = bmp.LockBits(
            new Rectangle(0, 0, bmp.Width, bmp.Height),
            ImageLockMode.ReadWrite, PixelFormat.Format32bppArgb);
        int stride = Math.Abs(data.Stride);
        byte[] pixels = new byte[stride * bmp.Height];
        Marshal.Copy(data.Scan0, pixels, 0, pixels.Length);
        for (int y = 0; y < bmp.Height; y++)
        {
            int row = y * stride;
            for (int x = 0; x < bmp.Width; x++)
            {
                int i = row + x * 4; // BGRA
                if (IsNearWhite(pixels[i], pixels[i + 1], pixels[i + 2]))
                {
                    pixels[i + 3] = 0;
                }
            }
        }
        Marshal.Copy(pixels, 0, data.Scan0, pixels.Length);
        bmp.UnlockBits(data);
    }
}
'@
Add-Type -TypeDefinition $helperSource -ReferencedAssemblies System.Drawing

$source = [System.Drawing.Image]::FromFile($sourcePath)
try {
    # Bounding box from a 256px scan copy, mapped back to source coordinates.
    $small = New-Object System.Drawing.Bitmap($source, 256, 256)
    try {
        $bbox = [LemonDashIconKeyer]::FindBBox($small)
    } finally {
        $small.Dispose()
    }
    if ($null -eq $bbox) { throw 'Icon source appears to be all white; nothing to crop.' }

    $scaleX = $source.Width / 256.0
    $scaleY = $source.Height / 256.0
    $padX = ($bbox[2] - $bbox[0] + 1) * $scaleX * 0.04
    $padY = ($bbox[3] - $bbox[1] + 1) * $scaleY * 0.04
    $cropX = [Math]::Max(0, [int][Math]::Floor($bbox[0] * $scaleX - $padX))
    $cropY = [Math]::Max(0, [int][Math]::Floor($bbox[1] * $scaleY - $padY))
    $cropRight = [Math]::Min($source.Width, [int][Math]::Ceiling(($bbox[2] + 1) * $scaleX + $padX))
    $cropBottom = [Math]::Min($source.Height, [int][Math]::Ceiling(($bbox[3] + 1) * $scaleY + $padY))
    $cropW = $cropRight - $cropX
    $cropH = $cropBottom - $cropY

    $cropped = New-Object System.Drawing.Bitmap($cropW, $cropH, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    try {
        $cg = [System.Drawing.Graphics]::FromImage($cropped)
        try {
            $cg.DrawImage($source, (New-Object System.Drawing.Rectangle(0, 0, $cropW, $cropH)),
                (New-Object System.Drawing.Rectangle($cropX, $cropY, $cropW, $cropH)),
                [System.Drawing.GraphicsUnit]::Pixel)
        } finally {
            $cg.Dispose()
        }
        [LemonDashIconKeyer]::KeyWhite($cropped)

        foreach ($size in 16, 32, 48, 128) {
            $canvas = New-Object System.Drawing.Bitmap($size, $size, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
            try {
                $g = [System.Drawing.Graphics]::FromImage($canvas)
                try {
                    $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality
                    $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
                    $g.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
                    $fitScale = [Math]::Min($size / [double]$cropW, $size / [double]$cropH)
                    $w = [Math]::Max(1, [int][Math]::Round($cropW * $fitScale))
                    $h = [Math]::Max(1, [int][Math]::Round($cropH * $fitScale))
                    $x = [int](($size - $w) / 2)
                    $y = [int](($size - $h) / 2)
                    $g.DrawImage($cropped, (New-Object System.Drawing.Rectangle($x, $y, $w, $h)))
                } finally {
                    $g.Dispose()
                }
                $outPath = Join-Path $outDir ("icon-{0}.png" -f $size)
                $canvas.Save($outPath, [System.Drawing.Imaging.ImageFormat]::Png)
                Write-Host ("Icon {0}  ({1} bytes)" -f $outPath, (Get-Item -LiteralPath $outPath).Length)
            } finally {
                $canvas.Dispose()
            }
        }
    } finally {
        $cropped.Dispose()
    }
} finally {
    $source.Dispose()
}
