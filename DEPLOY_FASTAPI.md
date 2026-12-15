# คู่มือฐานข้อมูลและการ Deploy — EQUIPMENT HUB 2.0 (FastAPI)

เอกสารนี้ใช้กับ Dilion IT เวอร์ชัน FastAPI + หน้าเว็บ Next.js/MUI (`backend/` และ `web/`)
เป้าหมายคือรันบน mini PC ด้วย Docker ใช้ฐานข้อมูล SQL และเข้าใช้งานในวง LAN ผ่านชื่อโดเมน

---

## 1. ฐานข้อมูล

ค่าเริ่มต้นคือ **SQL (SQLite)** เก็บเป็นไฟล์เดียวที่ `backend/data/equipment-hub.db`
ไม่ต้องติดตั้งโปรแกรมฐานข้อมูลเพิ่ม และสำรองได้ด้วยการคัดลอกไฟล์

| `STORAGE_BACKEND` | เก็บข้อมูลที่ไหน | ใช้เมื่อ |
|---|---|---|
| `sql` (ค่าเริ่มต้น) | ไฟล์ SQLite ใน `backend/data/` หรือฐานข้อมูลอื่นตาม `DATABASE_URL` | ใช้งานจริง |
| `google` | Google Sheets ผ่าน Service Account (ดูหัวข้อ 9) | ต้องการให้ข้อมูลอยู่ในชีต |
| `local` | ไฟล์ `backend/data/local-store.json` | ทดลอง |

### 1.1 โครงสร้างตาราง

| ตาราง | เก็บอะไร |
|---|---|
| `equipment` | รายการอุปกรณ์และวัสดุ |
| `stock_transactions` | สมุดบัญชีธุรกรรม (ยอดคงเหลือทั้งหมดคำนวณจากตารางนี้) |
| `loan_history` | รายการยืม-คืน |
| `asset_instances` | Serial Number รายชิ้น |
| `projects`, `project_assignments` | โครงการและอุปกรณ์ประจำโครงการ |
| `categories`, `locations`, `users` | ข้อมูลมาตรฐานและสิทธิ์ผู้ใช้ |
| `stock_takes` | การตรวจนับสต็อก |
| `audit_log` | บันทึกการตรวจสอบ |
| `config` | ค่าตั้งระบบ เช่น `AUTH_MODE`, `UNITS_CONFIG` |

ชื่อคอลัมน์เป็นตัวพิมพ์เล็กคั่นด้วยขีดล่าง เช่น `image_url`, `category_id`, `is_active`
ทุกตารางมีคอลัมน์ `row_num` เป็น primary key ซึ่งระบบใช้อ้างตำแหน่งแถว **ห้ามแก้ค่า `row_num`**

เปิดดูข้อมูลได้ด้วยโปรแกรม เช่น DB Browser for SQLite หรือคำสั่ง

```bash
sqlite3 backend/data/equipment-hub.db "select id, name, quantity from equipment limit 10"
```

เซิร์ฟเวอร์โหลดข้อมูลทั้งหมดไว้ในหน่วยความจำตอนเริ่มทำงาน ถ้าแก้ข้อมูลในฐานข้อมูลโดยตรง
ให้กด **ตั้งค่า > โหลดข้อมูลใหม่จากฐานข้อมูล** หรือรีสตาร์ตเซิร์ฟเวอร์หลังแก้

### 1.2 นำข้อมูลเดิมเข้า SQL

ทำขณะเซิร์ฟเวอร์ปิดอยู่ คำสั่งจะไม่ยอมเขียนทับฐานข้อมูลที่มีข้อมูลแล้ว (เว้นแต่ใส่ `--force`)

```bash
cd backend

# ไฟล์ JSON ที่เป็นรายการอุปกรณ์ (export จากชีต "รายการอุปกรณ์")
uv run python -m app.cli import-equipment data/local-db.json

# ย้ายข้อมูลทั้งหมดจาก Google Sheets (ต้องตั้งค่าตามหัวข้อ 9 ก่อน)
uv run python -m app.cli import-store google
```

หลังนำเข้ารายการอุปกรณ์ ระบบจะสร้างยอดเปิดคลัง (`OPENING`) ให้เองเมื่อเปิดเซิร์ฟเวอร์ครั้งถัดไป

> ไฟล์ `backend/data/local-db.json` ที่มีอุปกรณ์ 99 รายการ ถูกนำเข้า
> `backend/data/equipment-hub.db` ให้แล้ว ไฟล์ต้นฉบับยังอยู่ครบ

### 1.3 อัปเดตฐานข้อมูลจากไฟล์ JSON (ทำซ้ำได้)

เมื่อแก้ไขไฟล์ `backend/data/local-db.json` แล้วต้องการให้ฐานข้อมูลตรงกับไฟล์
ใช้คำสั่ง `sync-equipment` ซึ่งจับคู่ด้วยคอลัมน์ `ID`

```bash
cd backend
uv run python -m app.cli sync-equipment data/local-db.json --dry-run        # ดูก่อนว่าจะเปลี่ยนอะไร
uv run python -m app.cli sync-equipment data/local-db.json                  # อัปเดตจริง
uv run python -m app.cli sync-equipment data/local-db.json --set-quantity   # ปรับยอดสต็อกให้ตรงไฟล์ด้วย
```

| กรณี | สิ่งที่เกิดขึ้น |
|---|---|
| `ID` ใหม่ที่ยังไม่มีในฐานข้อมูล | เพิ่มรายการ พร้อมสร้างยอดเปิดคลัง |
| `ID` เดิม ข้อมูลเปลี่ยน (ชื่อ หมวดหมู่ ราคา หน่วย ฯลฯ) | อัปเดตและบันทึกใน Audit Log |
| จำนวน (`Quantity`) ไม่ตรงกับยอดในระบบ | แค่รายงาน ถ้าใส่ `--set-quantity` จะสร้างธุรกรรมปรับยอดให้ยอดรวมตรงกับไฟล์ โดยของที่ถูกยืมอยู่ยังคงอยู่ |
| รายการที่มีในฐานข้อมูลแต่ไม่มีในไฟล์ | ไม่แตะ คำสั่งนี้ไม่ลบข้อมูล |

**ต้องหยุดเซิร์ฟเวอร์ก่อนรันคำสั่งนี้** แล้วเปิดใหม่หลังเสร็จ
ถ้าใช้ Docker:

```bash
docker compose stop app
docker compose run --rm app .venv/bin/python -m app.cli sync-equipment data/local-db.json --dry-run
docker compose run --rm app .venv/bin/python -m app.cli sync-equipment data/local-db.json
docker compose start app
```

หากแก้ข้อมูลเพียงไม่กี่รายการ แก้จากหน้าเว็บ (ปุ่ม "แก้ไขข้อมูล" และ "รับเข้าคลัง") สะดวกกว่า
และไม่ต้องหยุดเซิร์ฟเวอร์

### 1.4 ใช้ฐานข้อมูล SQL ตัวอื่น

ตั้ง `DATABASE_URL` ใน `backend/.env` เป็น URL แบบ SQLAlchemy เช่น
`postgresql+psycopg://user:pass@host/dbname` และติดตั้ง driver เพิ่มเอง
ระบบถูกทดสอบกับ SQLite เท่านั้น ฐานข้อมูลอื่นยังไม่ได้ทดสอบ

---

## 2. เตรียม mini PC

1. ติดตั้ง Docker Engine และ Docker Compose ตาม <https://docs.docker.com/engine/install/>
2. ตั้ง **IP คงที่** ให้ mini PC (จองที่ DHCP ของเราเตอร์ หรือกำหนดในเครื่อง) เช่น `192.168.1.50`
3. คัดลอกโฟลเดอร์โปรเจกต์ทั้งโฟลเดอร์ไปไว้บน mini PC เช่น `/opt/equipment-hub`
   ต้องมี `backend/`, `web/`, `deploy/`, `Dockerfile`, `docker-compose.yml`, `Caddyfile`
   และ `backend/data/` (มีฐานข้อมูลอยู่ในนั้น)
4. ถ้าเปิด firewall ไว้ ให้อนุญาตพอร์ตที่ใช้

```bash
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
```

### 2.1 ถ้า mini PC เป็น Windows 10/11 (Docker Desktop)

ใช้ไฟล์ชุดเดียวกันได้ ต่างจาก Linux ดังนี้

1. ติดตั้ง **Docker Desktop** (ใช้ WSL 2 — Windows Home ใช้ได้) แล้วเปิด
   Settings > General > **Start Docker Desktop when you sign in to your computer**
   Docker Desktop เริ่มทำงานหลัง "ล็อกอิน Windows" เท่านั้น จึงควรตั้งให้เครื่องล็อกอินอัตโนมัติ
   และปิด Sleep/Hibernate (Settings > System > Power)
2. คัดลอกโปรเจกต์ไปไว้ เช่น `C:\equipment-hub` (ไม่ต้องคัดลอก `web\node_modules`, `backend\.venv`,
   `tmp-guidance-teacher-system`)
3. สร้าง `.env` จาก `.env.example` แล้วตั้งค่าอย่างน้อย

   ```ini
   LAN_IP=192.168.1.87
   MDNS_NAME=desktop-ed15817                # ชื่อเครื่อง Windows ตัวพิมพ์เล็ก (ดูด้วยคำสั่ง hostname)
   PUBLIC_BASE_URL=http://192.168.1.87/     # ลิงก์ที่พิมพ์ลง QR Code
   DATA_VOLUME=hub_data                     # เก็บฐานข้อมูลใน Docker volume (ดูหมายเหตุด้านล่าง)
   ```

4. เปิดพอร์ตใน Windows Firewall (PowerShell แบบ Run as Administrator) และตั้งเครือข่ายเป็น **Private**

   ```powershell
   New-NetFirewallRule -DisplayName "Dilion IT" -Direction Inbound -Protocol TCP -LocalPort 80,443 -Action Allow
   ```

5. นำข้อมูลเดิมใน `backend\data` เข้า volume (ทำครั้งเดียว ก่อนเปิดระบบครั้งแรก) แล้วเปิดระบบ

   ```powershell
   cd C:\equipment-hub
   docker compose build
   docker compose run --rm --no-deps -u 0 -v "${PWD}/backend/data:/src:ro" app sh -c "cp -a /src/. /app/backend/data/ && chown -R 1000:1000 /app/backend/data"
   docker compose up -d
   ```

**ทำไมต้อง `DATA_VOLUME=hub_data`** — โฟลเดอร์บนไดรฟ์ Windows ที่ผูกเข้าคอนเทนเนอร์ไม่รองรับการล็อกไฟล์
แบบที่ SQLite (โหมด WAL) ต้องใช้ได้ครบถ้วน อาจเกิด `database is locked` หรือไฟล์ฐานข้อมูลเสียหาย
Docker volume อยู่ในระบบไฟล์ของ Linux จึงไม่มีปัญหานี้ สำรองข้อมูลออกมาที่ Windows ด้วย

```powershell
docker compose cp app:/app/backend/data ./backup-data
```

**ชื่อแทน IP บน Windows** — โปรไฟล์ `mdns` และ `dns` ใช้กับ Docker Desktop ไม่ได้ (คอนเทนเนอร์ไม่ได้อยู่บนวง LAN โดยตรง)
ให้ใช้ชื่อเครื่อง Windows แทน: `http://desktop-ed15817.local/` (Windows ประกาศชื่อนี้เองอยู่แล้ว)
การตั้ง `MDNS_NAME` เป็นชื่อเครื่องทำให้ `https://desktop-ed15817.local/` ได้ใบรับรองที่ตรงชื่อด้วย

---

## 3. รันด้วย Docker

```bash
cd /opt/equipment-hub
cp .env.example .env
nano .env                      # แก้ LAN_IP, MDNS_NAME, HUB_DOMAIN, APP_UID, APP_GID
docker compose up -d --build
```

ค่าใน `.env`

| ตัวแปร | ความหมาย |
|---|---|
| `LAN_IP` | IP คงที่ของ mini PC |
| `MDNS_NAME` | ชื่อแบบ mDNS ผู้ใช้เปิด `http://<MDNS_NAME>.local/` (หัวข้อ 4 วิธีที่ 1) ค่าเริ่มต้น `dilion-it` |
| `HUB_DOMAIN` | ชื่อที่ตั้งใน DNS ภายใน เช่น `dilion-it.corp.lan` (หัวข้อ 4 วิธีที่ 2) |
| `HTTP_PORT`, `HTTPS_PORT` | พอร์ตบน mini PC ค่าเริ่มต้น 80 และ 443 |
| `APP_UID`, `APP_GID` | เจ้าของไฟล์ใน `backend/data` ดูได้จากคำสั่ง `id -u` และ `id -g` |
| `PUBLIC_BASE_URL` | URL ที่พิมพ์ลงใน QR Code ค่าเริ่มต้นคือ `http://HUB_DOMAIN/` |

สิ่งที่ถูกเปิดขึ้นมา

| service | หน้าที่ |
|---|---|
| `app` | FastAPI และหน้าเว็บ รัน 1 process เก็บข้อมูลใน `./backend/data` |
| `web` | Caddy รับพอร์ต 80/443 แล้วส่งต่อให้ `app` |
| `mdns` | (ตัวเลือก `--profile mdns`) ประกาศชื่อ `<MDNS_NAME>.local` ให้ทั้งวง LAN ดูหัวข้อ 4 |
| `dns` | (ตัวเลือก `--profile dns`) ตอบชื่อ `HUB_DOMAIN` ให้ทั้งวง LAN ดูหัวข้อ 4 |

ตรวจว่าทำงาน

```bash
docker compose ps
curl http://localhost/api/health          # ต้องเห็น "ok":true และ "backend":"sql"
```

จากเครื่องอื่นในวง LAN เปิด `http://192.168.1.50/` ได้ทันทีโดยยังไม่ต้องมีโดเมน

---

## 4. เข้าใช้งานด้วย "ชื่อ" แทนเลข IP ในวง LAN

ชื่อจะใช้ได้ก็ต่อเมื่ออุปกรณ์ในวง LAN รู้ว่าชื่อนั้นชี้ไปที่ IP ของ mini PC
มี 2 วิธีหลัก ใช้พร้อมกันได้ และ `http://<IP ของ mini PC>/` ยังใช้ได้เสมอ

| | วิธีที่ 1: mDNS (`.local`) | วิธีที่ 2: Local DNS บน Windows Server |
|---|---|---|
| ผู้ใช้พิมพ์ | `http://dilion-it.local/` | `http://dilion-it.<โดเมนภายใน>/` เช่น `http://dilion-it.corp.lan/` |
| ต้องตั้งค่าที่ | mini PC อย่างเดียว | DNS Server บน Windows Server (เครื่องที่รัน WDS/DHCP) |
| เหมาะกับ | วง LAN เดียว ไม่มีแอดมินเครือข่าย | องค์กรที่มี Windows Server แจก DHCP/DNS อยู่แล้ว, มีหลาย VLAN |
| ข้อจำกัด | ไม่ข้าม VLAN/เราเตอร์, Android ต่ำกว่า 12 ไม่รองรับ | ต้องมีสิทธิ์แก้ DNS Server |

ก่อนเริ่มทั้งสองวิธี: **จอง IP ของ mini PC ให้คงที่** (DHCP Reservation) แล้วใส่ใน `.env` เป็น `LAN_IP`

### วิธีที่ 1: ชื่อเครื่อง + mDNS

โปรเจกต์มี service `mdns` ประกาศชื่อ `<MDNS_NAME>.local` ให้ทั้งวง LAN เอง
ไม่ต้องตั้งค่าเราเตอร์ ไม่ต้องติดตั้ง Avahi บนเครื่อง และไม่เปลี่ยนชื่อเครื่อง (hostname) ของ mini PC

```bash
# .env
LAN_IP=192.168.1.50
MDNS_NAME=dilion-it          # ตัวอักษร a-z ตัวเลข และ - เท่านั้น ไม่ต้องใส่ .local

docker compose --profile mdns up -d --build
docker compose logs mdns     # ต้องเห็น: mDNS: http://dilion-it.local/ -> 192.168.1.50
```

จากเครื่องอื่นในวง เปิด `http://dilion-it.local/` ได้ทันที
(Windows 10/11, macOS, iOS, Android 12 ขึ้นไป และ Linux ที่มี Avahi รองรับ `.local` ในตัว)

ข้อควรรู้
- service `mdns` ใช้ `network_mode: host` จึงต้องรัน Docker บน **Linux**
  ถ้า Docker รันบน Windows ให้ใช้ชื่อเครื่อง Windows แทนได้เลย (`http://<ชื่อเครื่อง>/`) หรือใช้วิธีที่ 2
- mDNS ทำงานภายใน subnet เดียว ถ้าผู้ใช้อยู่คนละ VLAN ให้ใช้วิธีที่ 2
- ทดสอบจาก Windows: `ping dilion-it.local` หรือ `Resolve-DnsName dilion-it.local`

### วิธีที่ 2: Local DNS Server บน Windows Server (เครื่องที่รัน WDS)

เครื่อง Windows Server ที่รัน WDS มักเป็น DHCP/DNS ของวงอยู่แล้ว เพิ่มระเบียน A เพียง 1 รายการ
ทุกเครื่องที่ใช้ DNS ตัวนี้จะรู้จักชื่อทันที ไม่ต้องแตะเครื่องลูกข่าย

**ผ่านหน้าจอ (DNS Manager)**
1. เปิด **Server Manager → Tools → DNS**
2. ขยาย **Forward Lookup Zones** เลือกโซนภายในขององค์กร (เช่น `corp.lan`)
   ถ้ายังไม่มีโซน: คลิกขวา **New Zone… → Primary zone** ตั้งชื่อโซน เช่น `corp.lan`
3. คลิกขวาที่โซน → **New Host (A or AAAA)…**
   Name = `dilion-it`, IP address = IP ของ mini PC → **Add Host**

**ผ่าน PowerShell (Run as Administrator)**

```powershell
# ดูชื่อโซนที่มีอยู่
Get-DnsServerZone

# (เฉพาะกรณียังไม่มีโซนภายใน) สร้างโซนใหม่
Add-DnsServerPrimaryZone -Name "corp.lan" -ZoneFile "corp.lan.dns"

# เพิ่มชื่อ dilion-it.corp.lan -> IP ของ mini PC
Add-DnsServerResourceRecordA -ZoneName "corp.lan" -Name "dilion-it" -IPv4Address "192.168.1.50"

# ตรวจสอบ
Resolve-DnsName dilion-it.corp.lan -Server localhost
```

จากนั้นตั้งชื่อเดียวกันใน `.env` ของ mini PC แล้วสตาร์ตใหม่

```bash
HUB_DOMAIN=dilion-it.corp.lan
docker compose up -d
```

ตรวจให้แน่ใจว่าเครื่องลูกข่ายใช้ DNS ตัวนี้: ใน **DHCP → Scope Options → 006 DNS Servers**
ต้องเป็น IP ของ Windows Server (ดูที่เครื่องลูกข่ายด้วย `ipconfig /all`)
หลังเพิ่มระเบียน ถ้าเครื่องลูกข่ายยังไม่เห็นชื่อ ให้รัน `ipconfig /flushdns`

ข้อควรรู้
- อยากพิมพ์ชื่อสั้น ๆ `http://dilion-it/` ได้: ตั้ง **DHCP option 015 DNS Domain Name** เป็นชื่อโซน (`corp.lan`)
  เครื่องลูกข่ายจะต่อท้ายโดเมนให้เอง
- อย่าตั้งชื่อโซน DNS ลงท้ายด้วย `.local` เพราะชนกับ mDNS (วิธีที่ 1)
- WDS ใช้ DHCP option 66/67 สำหรับ PXE เท่านั้น การเพิ่มระเบียน DNS ไม่กระทบการทำงานของ WDS

### ทางเลือกอื่น (เมื่อไม่มี Windows Server)

- **เราเตอร์มีเมนู Local DNS / Static DNS**: เพิ่ม `HUB_DOMAIN` → IP ของ mini PC ที่เราเตอร์
- **DNS ในตัวของโปรเจกต์**: `docker compose --profile dns up -d --build`
  service `dns` จะตอบ `HUB_DOMAIN` เป็น `LAN_IP` และส่งชื่ออื่นต่อไปยัง DNS ภายนอก
  จากนั้นตั้ง **DNS server ของ DHCP** เป็น IP ของ mini PC (ถ้า mini PC ปิด อุปกรณ์ในวงจะเปิดเว็บอื่นไม่ได้
  จึงควรใส่ DNS สำรองเป็นตัวที่สอง)
- **แก้ไฟล์ hosts รายเครื่อง**: เพิ่มบรรทัด `192.168.1.50 dilion-it.lan`
  ใน `C:\Windows\System32\drivers\etc\hosts` (Windows) หรือ `/etc/hosts` (macOS, Linux) มือถือแก้ไฟล์นี้ไม่ได้

### ลิงก์ใน QR Code

ลิงก์ที่พิมพ์ลง QR ใช้ค่า `PUBLIC_BASE_URL` (ค่าเริ่มต้น `http://<HUB_DOMAIN>/`)
ถ้าใช้วิธีที่ 1 อย่างเดียว ให้ตั้ง `PUBLIC_BASE_URL=http://dilion-it.local/` ใน `.env`
**เมื่อพิมพ์ป้าย QR ไปแล้ว อย่าเปลี่ยนชื่อนี้** ไม่เช่นนั้นป้ายเดิมจะเปิดไม่ได้เมื่อสแกนด้วยกล้องมือถือโดยตรง

## 5. HTTPS และการสแกนด้วยกล้อง

- `http://HUB_DOMAIN/` ใช้ได้ทุกเครื่องโดยไม่ต้องติดตั้งอะไร ทุกฟังก์ชันทำงาน ยกเว้นกล้องสด
- เบราว์เซอร์อนุญาตกล้องสดเฉพาะหน้า HTTPS ถ้าไม่ใช้ HTTPS ยังสแกนได้ด้วยปุ่มถ่ายรูป
- `https://HUB_DOMAIN/` เปิดไว้ให้แล้ว ใช้ใบรับรองที่ Caddy ออกเอง เบราว์เซอร์จะเตือนว่าไม่น่าเชื่อถือ
  จนกว่าจะติดตั้ง root certificate ของ Caddy ลงในอุปกรณ์นั้น

ดึง root certificate ออกมา

```bash
docker compose cp web:/data/caddy/pki/authorities/local/root.crt ./equipment-hub-root.crt
```

แล้วติดตั้งไฟล์นี้เป็น Trusted Root CA ในแต่ละอุปกรณ์ที่ต้องใช้กล้องสด
ถ้าต้องการให้ QR Code ชี้ไปที่ HTTPS ให้ตั้ง `PUBLIC_BASE_URL=https://equipment-hub.lan/` ใน `.env`

---

## 6. สิทธิ์การเข้าใช้งาน

**ครั้งแรกที่เปิดหน้าเว็บ** ระบบจะให้สร้างบัญชี **SuperAdmin** (ชื่อผู้ใช้ + รหัสผ่าน)
หลังจากนั้นทุกคนต้องเข้าสู่ระบบก่อนใช้งาน (โหมด `STRICT`)

- SuperAdmin ทำได้ทุกอย่าง และเป็นบทบาทเดียวที่สร้างผู้ใช้ กำหนดบทบาท ตั้งรหัสผ่านใหม่
  ปิดบัญชี และเปลี่ยนโหมดการเข้าถึงได้ ที่หน้า **ตั้งค่า > เพิ่มผู้ใช้ / กำหนดบทบาท**
- บทบาท: `User` (ยืม คืน เบิก) · `Storekeeper` (จัดการอุปกรณ์ รับของเข้า) ·
  `Admin` (ปรับยอด อนุมัติ ตัดจำหน่าย สำรองข้อมูล) · `SuperAdmin`
- ผู้ใช้เปลี่ยนรหัสผ่านของตนเองได้จากเมนูบัญชีมุมขวาบน
- ใส่รหัสผ่านผิด 5 ครั้งติดกัน ต้องรอ 5 นาที
- ถ้าต้องการให้คนที่ไม่เข้าสู่ระบบยังยืม-คืนได้ ให้ SuperAdmin เปลี่ยนโหมดที่
  **ตั้งค่า > การเข้าถึงผ่านลิงก์** เป็น `OPEN_USER`

**ลืมรหัสผ่าน SuperAdmin / ไม่มีใครเข้าระบบได้**

```bash
docker compose exec app .venv/bin/python -m app.cli create-superadmin <ชื่อผู้ใช้>
docker compose restart app
```

คำสั่งนี้สร้างบัญชีใหม่ หรือตั้งรหัสผ่านใหม่ให้บัญชีเดิมและยกเป็น SuperAdmin

การเข้าสู่ระบบด้วย Google (`GOOGLE_CLIENT_ID`) ยังใช้ร่วมกันได้ แต่ต้องใช้โดเมนจริงที่มี HTTPS
จึงใช้กับชื่อโดเมนในวง LAN อย่าง `.lan` ไม่ได้

---

## 7. การดูแลระบบ

**ดู log และสถานะ**

```bash
docker compose ps
docker compose logs -f app
```

**อัปเดตโค้ด** วางโค้ดใหม่ทับ (ไม่ทับ `.env` และ `backend/data/`) แล้วสั่ง

```bash
docker compose up -d --build
```

**เปิดเองหลังไฟดับ** ทุก service ตั้ง `restart: unless-stopped` ไว้แล้ว
ขอเพียงให้ Docker เริ่มพร้อมเครื่อง: `sudo systemctl enable docker`

**สำรองข้อมูล** ทุกอย่างที่ต้องสำรองอยู่ใน `backend/data/`

- `equipment-hub.db` ฐานข้อมูล (มีไฟล์ `-wal` และ `-shm` คู่กันขณะเซิร์ฟเวอร์ทำงาน)
- `images/` รูปอุปกรณ์ที่อัปโหลด
- ปุ่ม **ตั้งค่า > สำรองฐานข้อมูล** สร้างสำเนาที่สมบูรณ์ไว้ใน `backend/data/backups/` ได้ขณะระบบทำงาน
- ควรคัดลอกโฟลเดอร์ `backups/` และ `images/` ไปเก็บนอกเครื่องเป็นระยะ
  ถ้าจะคัดลอก `equipment-hub.db` โดยตรง ให้หยุดระบบก่อนด้วย `docker compose stop app`

**กู้คืน** หยุดระบบ นำไฟล์สำรองมาวางเป็น `backend/data/equipment-hub.db`
ลบไฟล์ `-wal` และ `-shm` เดิม แล้ว `docker compose up -d`

**รูปอุปกรณ์เดิมที่เป็นลิงก์ Google Drive** จะแสดงได้เมื่อ mini PC ออกอินเทอร์เน็ตได้ และ
ไฟล์ถูกแชร์แบบ "ทุกคนที่มีลิงก์" หรือวาง key ของ Service Account ที่มีสิทธิ์อ่านโฟลเดอร์รูป
แล้วตั้ง `GOOGLE_APPLICATION_CREDENTIALS` ใน `backend/.env` (ต้อง mount ไฟล์ key เข้า container ด้วย)
รูปที่เปิดได้แล้วจะถูกเก็บสำเนาไว้ใน `backend/data/image_cache/`

---

## 8. รันโดยไม่ใช้ Docker

```bash
cd web && npm ci && npm run build && cd ..   # สร้างหน้าเว็บลง web/out (ต้องมี Node.js 20 ขึ้นไป) ทำครั้งแรกและทุกครั้งที่อัปเดตหน้าเว็บ
cd backend
uv sync
./run.sh                        # http://localhost:8000
```

ใช้ฐานข้อมูลไฟล์เดียวกัน (`backend/data/equipment-hub.db`)
ห้ามรันแบบนี้พร้อมกับ Docker เพราะจะมีสอง process เขียนฐานข้อมูลเดียวกัน

---

## 9. ใช้ Google Sheets เป็นฐานข้อมูล (ตัวเลือก)

1. ใน Google Cloud เปิดใช้ **Google Sheets API** และ **Google Drive API**
   สร้าง Service Account และดาวน์โหลด key แบบ JSON
2. แชร์ Spreadsheet ให้อีเมลของ Service Account ด้วยสิทธิ์ Editor
3. ตั้งค่าใน `backend/.env`

```ini
STORAGE_BACKEND=google
SPREADSHEET_ID=<ID ใน URL ของ Spreadsheet>
GOOGLE_APPLICATION_CREDENTIALS=./service-account.json
```

ในโหมดนี้การเขียนจะเข้าหน่วยความจำก่อนแล้วซิงก์ลงชีตเบื้องหลัง
ห้ามแทรก ลบ หรือเรียงแถวในชีตขณะเซิร์ฟเวอร์ทำงาน
ถ้าต้องการย้ายจากชีตมา SQL แบบครั้งเดียว ใช้คำสั่ง `import-store google` ในหัวข้อ 1.2
โหมดนี้ยังไม่ได้ทดสอบกับ Google จริง

---

## 10. ปัญหาที่พบบ่อย

| อาการ | สาเหตุและวิธีแก้ |
|---|---|
| เปิดด้วย IP ได้ แต่เปิดด้วยชื่อโดเมนไม่ได้ | อุปกรณ์ยังไม่รู้จักชื่อ ทำตามหัวข้อ 4 แล้วทดสอบด้วย `nslookup equipment-hub.lan` |
| `docker compose up` แจ้งว่าพอร์ต 80 ถูกใช้อยู่ | มีโปรแกรมอื่นใช้พอร์ต เปลี่ยน `HTTP_PORT` ใน `.env` แล้วเข้าด้วย `http://ชื่อ:พอร์ต/` |
| เปิด `http://dilion-it.local/` ไม่ได้ | ดู `docker compose logs mdns` ว่า IP ถูกต้อง, เครื่องลูกข่ายอยู่ subnet เดียวกัน, ไฟร์วอลล์ของ mini PC เปิด UDP 5353 (`sudo ufw allow 5353/udp`) |
| service `dns` เปิดไม่ขึ้น | `LAN_IP` ไม่ตรงกับ IP จริงของ mini PC หรือพอร์ต 53 บน IP นั้นถูกใช้อยู่ |
| `app` รีสตาร์ตวนและ log แจ้ง permission denied | `APP_UID`/`APP_GID` ไม่ตรงกับเจ้าของโฟลเดอร์ `backend/data` |
| เบราว์เซอร์เตือนใบรับรองที่ `https://` | ยังไม่ได้ติดตั้ง root certificate ตามหัวข้อ 5 หรือใช้ `http://` แทน |
| ปุ่มกล้องสดแจ้งว่าไม่รองรับ | หน้าเว็บเปิดผ่าน HTTP ใช้ HTTPS หรือใช้ปุ่มถ่ายรูป |
| แก้ข้อมูลในฐานข้อมูลแล้วหน้าเว็บไม่เปลี่ยน | กด **ตั้งค่า > โหลดข้อมูลใหม่จากฐานข้อมูล** หรือ `docker compose restart app` |
| QR Code เปิดผิดที่อยู่ | ตั้ง `PUBLIC_BASE_URL` ใน `.env` ให้ตรงกับ URL ที่ใช้จริง แล้วพิมพ์ป้ายใหม่ |
