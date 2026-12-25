# Direct delivery from a server-owned mailbox

Postfix sends to the recipient domain's MX on TCP port 25 and verifies its TLS certificate. OpenDKIM signs messages submitted by the backend. The sending address has a local Maildir for replies and delivery reports. The example below uses `vertex-ai@mail.example.org`, a Docker bridge at `172.30.48.1` and a host uplink at `192.0.2.10`. Substitute the site's addresses, recipient domains and certificate paths throughout.

## Mailbox and address rules

Install `postfix`, `opendkim`, `opendkim-tools` and `ca-certificates`. Connect the backend as described in the [Postfix setup](README.md#connect-the-backend). Set `SMTP_FROM_EMAIL` to the sending address, leave the backend SMTP credentials empty and point `SMTP_HOST` at the private listener using a name on its certificate.

Create a system user named `multica-vmail` with a private group, home directory `/var/lib/multica-mail` and shell `/usr/sbin/nologin`. Create `/var/lib/multica-mail/mailboxes/vertex-ai/{cur,new,tmp}` and give this user ownership of the mail directory and its contents with mode `0700`.

Create `/etc/postfix/multica` with mode `0711`. Install the following root-owned maps there. Use one entry per line. Build each hash table with `postmap hash:/etc/postfix/multica/NAME`. Set the text rules and compiled hash tables to mode `0644`.

| File | Type | Entries |
| --- | --- | --- |
| `senders` | hash | `vertex-ai@mail.example.org OK` |
| `headers` | regexp | `/^From:/ REPLACE From: Vertex AI <vertex-ai@mail.example.org>` |
| `mailboxes` | hash | `vertex-ai@mail.example.org vertex-ai/` |
| `aliases` | hash | `postmaster@mail.example.org vertex-ai@mail.example.org` |
| `inbox-recipients` | hash | `vertex-ai@mail.example.org OK` and `postmaster@mail.example.org OK` |

In the regexp file `recipients`, allow the member domains and the local mailbox addresses.

```text
/^.+@(example[.]org|example[.]net)$/ OK
/^(vertex-ai|postmaster)@mail[.]example[.]org$/ OK
```

## Signing key

Create `/etc/opendkim/multica/keys` and its parent `multica` with owner `root:opendkim` and mode `0750`. For a new mailbox, generate a key once with `opendkim-genkey -b 2048 -d mail.example.org -s multica -D /etc/opendkim/multica/keys`. When restoring an existing mailbox, restore its corresponding key. Set the owner of `multica.private` to `opendkim:opendkim` and its mode to `0600`. The companion `multica.txt` contains the public DNS record used by receiving providers to check signatures.

Create the following files in `/etc/opendkim/multica`, readable by the `opendkim` group.

| File | Entries |
| --- | --- |
| `TrustedHosts` | `127.0.0.1`, `::1` and `172.30.48.0/29`, each on its own line |
| `KeyTable` | `multica._domainkey.mail.example.org mail.example.org:multica:/etc/opendkim/multica/keys/multica.private` |
| `SigningTable` | `vertex-ai@mail.example.org multica._domainkey.mail.example.org` |

Set the following values in `/etc/opendkim.conf`. Validate with `opendkim -n -x /etc/opendkim.conf`, then enable and restart `opendkim.service`.

```text
Socket        inet:8891@127.0.0.1
Mode          s
KeyTable      file:/etc/opendkim/multica/KeyTable
SigningTable  refile:/etc/opendkim/multica/SigningTable
InternalHosts /etc/opendkim/multica/TrustedHosts
```

## Postfix

Apply the [private submission and queue settings](main.cf.example), then set the following direct-delivery values in `main.cf` before starting Postfix. Set `virtual_uid_maps` and `virtual_gid_maps` to `static:` followed by the numeric values from `id -u multica-vmail` and `id -g multica-vmail`, respectively.

```ini
myhostname = mail.example.org
myorigin = $myhostname
inet_interfaces = 172.30.48.1, 192.0.2.10
relayhost =
smtp_sasl_auth_enable = no
smtp_sasl_password_maps =
smtp_tls_wrappermode = no
smtp_tls_security_level = verify
smtp_tls_verify_cert_match = hostname
smtp_tls_loglevel = 1
smtp_helo_name = $myhostname
virtual_mailbox_domains = mail.example.org
virtual_mailbox_base = /var/lib/multica-mail/mailboxes
virtual_mailbox_maps = hash:/etc/postfix/multica/mailboxes
virtual_alias_maps = hash:/etc/postfix/multica/aliases
virtual_transport = virtual
smtpd_recipient_restrictions = reject_non_fqdn_recipient, check_recipient_access regexp:/etc/postfix/multica/recipients, reject
smtpd_milters = inet:127.0.0.1:8891
non_smtpd_milters = inet:127.0.0.1:8891
milter_protocol = 6
milter_default_action = tempfail
```

In `master.cf`, replace the default `smtp inet` listener with the following services. Keep the distribution's `smtp unix` delivery service. The private bridge accepts application submissions. The uplink accepts mail addressed to the local mailbox and its postmaster alias, preserving incoming headers.

```text
172.30.48.1:smtp inet n - y - - smtpd
192.0.2.10:smtp inet n - y - - smtpd
  -o syslog_name=postfix/multica-inbound
  -o smtpd_client_restrictions=
  -o smtpd_sender_restrictions=
  -o smtpd_relay_restrictions=reject_unauth_destination
  -o { smtpd_recipient_restrictions = reject_non_fqdn_recipient, reject_unlisted_recipient, check_recipient_access hash:/etc/postfix/multica/inbox-recipients, reject }
  -o smtpd_tls_security_level=may
  -o smtpd_milters=
  -o recipient_delimiter=
  -o cleanup_service_name=multica-inbound-cleanup
multica-inbound-cleanup unix n - y - 0 cleanup
  -o header_checks=
```

On Ubuntu, configure the following unit dependencies for `postfix@-.service`. When switching from the NetEase setup, remove its `ConditionFileNotEmpty` drop-in and retire both the old password file and its compiled table. Run `systemctl daemon-reload`, `postfix check` and `systemctl restart postfix@-.service`. Install the repository's `multica-mail-setup` command in `/usr/local/sbin` with mode `0750`.

```ini
[Unit]
Wants=docker.service opendkim.service
After=docker.service opendkim.service
ConditionFileNotEmpty=/etc/opendkim/multica/keys/multica.private
```

Use `multica-mail-setup --status` to check the local mailbox and services. Submit a message over the private listener to the local mailbox to inspect its display name and signature. For an end-to-end check, request one code from the login page for a mailbox you control. The outgoing Postfix log records the recipient provider's acknowledgement. Confirm inbox placement in the receiving mailbox.
