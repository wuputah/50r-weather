# LFC TV on Windows — Ubuntu WSL2 + Docker Engine Guide

This setup runs LFC TV (and any additional containerized apps) inside **Ubuntu on WSL2** using **Docker Engine**—no Docker Desktop required—while an older MacBook Pro (or any browser on the clubhouse LAN) simply opens `http://<windows-pc-ip>:8780/` fullscreen.

---

## 1. Windows Host Setup (PowerShell as Administrator)

### A. Install Ubuntu WSL (if not already installed)
```powershell
wsl --install -d Ubuntu
```
Reboot if prompted, then complete the initial Ubuntu username/password prompt.

### B. Enable Mirrored Networking (Windows 11 22H2+)
Create or edit `%UserProfile%\.wslconfig` so LAN devices (like the MacBook Pro) can reach port `8780` directly and outbound LAN requests (like Roku TV ECP on port `8060`) work seamlessly:

```ini
[wsl2]
networkingMode=mirrored

[experimental]
hostAddressLoopback=true
```

> **Windows 10 note:** `networkingMode=mirrored` is Windows 11 22H2+ only. On Windows 10, omit it and forward port `8780` from Windows to the WSL2 IP with `netsh interface portproxy`.

### C. Allow Port 8780 Through Both Firewalls
With WSL2 mirrored networking on Windows 11, inbound LAN traffic passes through **two** firewalls—the Windows Defender Firewall and the Hyper-V Firewall for WSL (which blocks inbound traffic by default):

```powershell
# 1. Windows Defender Firewall (requires your LAN/Wi-Fi profile to be Private, not Public)
New-NetFirewallRule -DisplayName "LFC-TV (TCP 8780)" -Direction Inbound -Protocol TCP -LocalPort 8780 -Action Allow -Profile Private

# 2. Windows 11 Hyper-V Firewall for WSL
New-NetFirewallHyperVRule -Name "LFC-TV-WSL" -DisplayName "LFC-TV WSL (TCP 8780)" -Direction Inbound -VMCreatorId "{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}" -Protocol TCP -LocalPorts 8780
```

*(If `Get-NetConnectionProfile` shows your network as `Public`, switch it to `Private` in Windows Settings → Network & internet → Properties, or `Set-NetConnectionProfile -InterfaceIndex <idx> -NetworkCategory Private`.)*

### D. Keep Ubuntu WSL Running Automatically
WSL2 shuts down ~8 seconds after the last terminal closes unless a background process stays open. Register a Windows Task Scheduler task so Ubuntu stays running in the background whenever you sign in.

Paste these commands into **PowerShell** while signed in as your normal Windows user account (the same account you installed Ubuntu under):

```powershell
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-WindowStyle Hidden -NoProfile -Command `"wsl.exe -d Ubuntu -- sleep infinity`""
$trigger = New-ScheduledTaskTrigger -AtLogOn
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName "WSL-KeepAlive" -Action $action -Trigger $trigger -Settings $settings -Force
```

That registers the task to start automatically on every Windows login. After you run `wsl --shutdown` in Step 2A below, start the task immediately without rebooting by running:

```powershell
Start-ScheduledTask -TaskName "WSL-KeepAlive"
```

*(You can verify it's running anytime with `Get-ScheduledTask -TaskName "WSL-KeepAlive"`. Do **not** configure this task to run as `NT AUTHORITY\SYSTEM`, because WSL distributions are per-user and `SYSTEM` cannot see your Ubuntu install.)*

---

## 2. Inside Ubuntu WSL

### A. Enable `systemd`
`systemd` lets Docker and `cron` start automatically whenever Ubuntu WSL boots:

```bash
printf '[boot]\nsystemd=true\n' | sudo tee /etc/wsl.conf
```

Restart WSL from Windows PowerShell so `/etc/wsl.conf` takes effect:
```powershell
wsl --shutdown
```
Reopen the **Ubuntu** terminal.

### B. Install Docker Engine (Not Docker Desktop)
```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"
```
Close and reopen the **Ubuntu** terminal (or run `newgrp docker`) so your group membership refreshes, then confirm:
```bash
docker info
docker compose version
```

### C. Clone and Run Setup
Clone inside the Linux filesystem (`~/lfc-tv`, **not** `/mnt/c/...`, which has much slower file I/O):

```bash
git clone https://github.com/wuputah/50r-weather.git ~/lfc-tv
cd ~/lfc-tv
./scripts/linux/setup-docker.sh
```

`scripts/linux/setup-docker.sh` will:
1. Verify `git`, `docker`, `docker compose`, and `curl`.
2. Create a starter `.env.local` if neither `.env` nor `.env.local` exists.
3. Build and start the container via [compose.yaml](compose.yaml) (`restart: unless-stopped`, `HOST=0.0.0.0`, `PORT=8780`).
4. Install a 6-hour `cron` job (`0 */6 * * *`) running [scripts/linux/update-docker.sh](scripts/linux/update-docker.sh).
5. Verify `http://127.0.0.1:8780/api/version`.

---

## 3. Optional Clubhouse Configuration (`.env.local`)

Edit `~/lfc-tv/.env.local` to configure Roku TV power scheduling or custom ADS-B feeds (see [README.md](README.md) for all variables), then recreate the container:

```bash
cd ~/lfc-tv
docker compose up -d --force-recreate
```

---

## 4. Managing, Updating & Logs

- **Run an update check manually:**
  ```bash
  cd ~/lfc-tv
  ./scripts/linux/update-docker.sh            # pulls & rebuilds only if new commits exist
  ./scripts/linux/update-docker.sh --restart  # also recreates container if already up to date
  ```
- **Check container status & logs:**
  ```bash
  docker ps
  docker logs -f lfc-tv
  ```
- **Check 6-hour auto-updater logs:**
  ```bash
  tail -f ~/.local/state/lfc-tv/updater.log
  ```

---

## 5. One-Time Windows & Display Setup

1. **Keep the Windows PC awake on AC power:** *Settings → System → Power & sleep* → set sleep to **Never** when plugged in.
2. **Enable Windows auto-login** (if unattended after power outages) so `WSL-KeepAlive` starts at logon.
3. **Give the Windows PC a static IP / router DHCP reservation** so its LAN IP doesn't change.
4. **On the MacBook Pro display:** Set its browser startup page to `http://<windows-pc-ip>:8780/`, launch the browser on login, and put it in fullscreen (`Control+Command+F`).

---

## 6. Running a Second App Alongside LFC TV

Keep your second app in its own directory inside Ubuntu (e.g., `~/second-app`) with its own `compose.yaml` on a different port (for example `8080:8080`), set `restart: unless-stopped`, and open that port in both firewalls:

```powershell
New-NetFirewallRule -DisplayName "Second-App (TCP 8080)" -Direction Inbound -Protocol TCP -LocalPort 8080 -Action Allow -Profile Private
New-NetFirewallHyperVRule -Name "Second-App-WSL" -DisplayName "Second-App WSL (TCP 8080)" -Direction Inbound -VMCreatorId "{40E0AC32-46A5-438A-A0B2-2B479E8F2E90}" -Protocol TCP -LocalPorts 8080
```

Docker + `systemd` inside Ubuntu WSL will bring both stacks back up automatically whenever the Windows PC restarts.
