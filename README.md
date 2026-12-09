# LFC TV v1.1 — macOS

Unzip and double-click `Start LFC TV.command`. Keep Terminal open and Mac awake. Browser opens on port `8771`. Older LFC TV servers are stopped when identifiable; older files are retained. If blocked by macOS, use Finder Open or run the launcher with `bash`.

**New:** NWS precipitation probability, forecast flight-category colors, density altitude source label, METAR feed check age and subtle styling. Missing values show a dash. Nearby observations and model estimates are not an official briefing. Live feeds and Mac display require verification. Automatic reboot startup is not configured. Preserve announcements and media by copying them from your previous folder if needed.

## Roku TV Automatic Power Schedule (Optional)

`server.py` can turn a Roku TV off at 10:00 PM CT and back on at 7:00 AM CT over the local network using Roku ECP (port `8060`).

### 1. Configure constants in `server.py`
- `ROKU_TV_IP`: Set to the Roku TV's local IP address (e.g. `'192.168.1.50'`). Leave empty (`''`) to disable this feature.
- `ROKU_HDMI_INPUT`: Optional HDMI input to select on wake (e.g. `'HDMI1'`, `'HDMI2'`, `'1'`, or `'InputHDMI1'`).
- `ROKU_OFF_HOUR` / `ROKU_ON_HOUR`: Defaults to `22` (10:00 PM) and `7` (7:00 AM) in `America/Chicago`.

### 2. One-time settings on the Roku TV
Ensure the Roku TV is on the same local network as the Mac (a static IP / router DHCP reservation is recommended), then enable:

- **Settings → System → Advanced system settings → Control by mobile apps → Enabled**
- **Settings → System → Power → Fast TV Start → Enabled** *(required so the TV stays reachable for the 7:00 AM `PowerOn` command)*
- **Settings → System → Power → Power on →** select the HDMI input the Mac is connected to

### 3. Quick test
From Terminal in the `LFC-TV` folder after setting `ROKU_TV_IP`:

```bash
python3 -c "import server; server.roku_power_off()"
python3 -c "import server; server.roku_power_on()"
```
