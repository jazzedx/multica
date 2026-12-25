# Verification mail through Postfix

The backend submits mail to Postfix on a private Docker bridge. The Vertex Harness deployment uses a server-owned mailbox, signs outgoing messages and delivers them directly to the recipient's mail provider. Use the [direct delivery setup](direct-delivery.md) for this configuration. The optional NetEase relay setup below uses a dedicated enterprise mailbox and its client authorization code. Both configurations use Ubuntu 22.04.

## Connect the backend

The [Compose overlay](../../docker-compose.vertex-harness.yml) attaches the backend to the external network `multica_mail`. Choose a free subnet on the host. The examples use `172.30.48.0/29`.

```sh
docker network create --driver bridge --internal --subnet 172.30.48.0/29 --gateway 172.30.48.1 multica_mail
```

Set the following in the deployment's private `.env`. Use a hostname covered by the host's TLS certificate and trusted by the backend. Set the sender to the bare address of the service mailbox. The Vertex Harness overlay sets the sender for that deployment.

```dotenv
MULTICA_AUTH_MODE=password-email
MULTICA_MAIL_HOST_ENTRY=relay.example.org=172.30.48.1
SMTP_HOST=relay.example.org
SMTP_PORT=25
SMTP_TLS=starttls
SMTP_TLS_INSECURE=false
SMTP_FROM_EMAIL=alerts@example.org
SMTP_USERNAME=
SMTP_PASSWORD=
```

## Optional NetEase relay

1. Install `postfix`, `libsasl2-modules` and `ca-certificates`. Merge [the example settings](main.cf.example) into `/etc/postfix/main.cf`. Use the bridge gateway for `inet_interfaces`, its subnet for `mynetworks`, and the relay certificate and key for incoming TLS. Set `smtp_helo_name` to your public mail greeting hostname.
2. Create the lookup directory and install the setup command from the repository root.

   ```sh
   sudo install -d -o root -g root -m 0711 /etc/postfix/multica
   sudo install -o root -g root -m 0750 deploy/postfix/multica-mail-setup /usr/local/sbin/multica-mail-setup
   ```

3. Create the two text files below. Use the same sender as `SMTP_FROM_EMAIL`. The first file allows that envelope sender. The second sets the name recipients see.

   | File | Example line |
   | --- | --- |
   | `/etc/postfix/multica/senders` | `alerts@example.org OK` |
   | `/etc/postfix/multica/headers` | `/^From:/ REPLACE From: Vertex AI <alerts@example.org>` |

4. Build the sender lookup table and make it and the header rule readable by Postfix.

   ```sh
   sudo postmap hash:/etc/postfix/multica/senders
   sudo chmod 0644 /etc/postfix/multica/senders.db /etc/postfix/multica/headers
   ```

5. On Ubuntu, use `sudo systemctl edit postfix@-.service` to start Postfix after Docker restores the bridge and the mailbox authorization has been installed.

   ```ini
   [Unit]
   Wants=docker.service
   After=docker.service
   ConditionFileNotEmpty=/etc/postfix/multica/sasl_passwd
   ```

6. Enable SMTP for the dedicated mailbox in NetEase and obtain its client authorization code. Run `sudo multica-mail-setup` in an interactive terminal and enter the code at the hidden prompt. The command authenticates as the address in `senders`, checks that NetEase accepts it as the sender, then installs the credentials with root-only permissions and starts or reloads Postfix. Use the same command to rotate the code. Run `sudo multica-mail-setup --status` to check the configured sender and service state.

## Verify delivery

Run `sudo postfix check` and restart `postfix@-.service`. Use `ss -ltn` to confirm that port 25 listens on the chosen bridge gateway. Recreate the backend with your usual Compose files and the mail overlay to load the new settings. From the login page, request a code for a mailbox you control and use it to sign in. The sender should appear as **Vertex AI**. Use `sudo postqueue -p` to check for deferred delivery.
