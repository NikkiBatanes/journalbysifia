"""Preview a synthetic Journal Cloud reminder or send one copy to a QA mailbox."""

import argparse
from datetime import datetime, timedelta, timezone
from email.errors import HeaderParseError
from email.headerregistry import Address
from email.message import EmailMessage
from email.utils import format_datetime, make_msgid
from getpass import getpass
import smtplib
import ssl
import sys

HOST = "mail.sifia.app"
PORT = 465
SENDER = "journal@sifia.app"


def make_message(recipient, now):
    due = (now + timedelta(days=7)).astimezone(timezone.utc)
    message = EmailMessage()
    message["From"] = Address("Journal by siFia", addr_spec=SENDER)
    message["To"] = recipient
    message["Date"] = format_datetime(now)
    message["Message-ID"] = make_msgid(domain="sifia.app")
    message["Subject"] = "[QA] Your Journal Cloud backup recovery period is ending"
    message.set_content(
        "This is a delivery test using an example deadline. No action is needed.\n\n"
        f"You can restore your Journal Cloud backups until {due:%d %B %Y at %H:%M UTC}.\n"
        "Open Journal by siFia and go to More → Account & Data → Journal Cloud.\n"
        "Entries already saved on your device stay available there.\n"
    )
    return message


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--send", action="store_true", help="send one message to your QA inbox")
    args = parser.parse_args()
    if not args.send:
        print(make_message(Address(addr_spec="preview@example.invalid"), datetime.now(timezone.utc)).get_body().get_content())
        return

    if not sys.stdin.isatty():
        parser.error("Run --send in an interactive terminal.")
    raw = input("QA email address you control: ").strip()
    try:
        recipient = Address(addr_spec=raw)
    except (HeaderParseError, ValueError):
        parser.error("Enter a single QA email address.")
    if not recipient.username or not recipient.domain or not raw.isascii():
        parser.error("Enter a complete ASCII QA email address.")

    username = input(f"SMTP username (Return for {SENDER}): ").strip() or SENDER
    password = getpass(f"Mailbox password for {username} (hidden): ")
    if not password:
        parser.error("Enter the mailbox password.")
    message = make_message(recipient, datetime.now(timezone.utc))
    print(f"Sending one QA reminder from {SENDER} to {recipient.addr_spec}.")
    try:
        client = smtplib.SMTP_SSL(HOST, PORT, context=ssl.create_default_context(), timeout=15)
    except OSError as error:
        sys.exit(f"Could not connect securely to {HOST} ({type(error).__name__}).")
    try:
        try:
            client.login(username, password)
        except smtplib.SMTPAuthenticationError:
            sys.exit("Mail server declined the SMTP login. Check the username and password in your mail hosting account.")
        except (OSError, smtplib.SMTPException) as error:
            sys.exit(f"SMTP login did not complete ({type(error).__name__}).")
        try:
            client.send_message(message, from_addr=SENDER, to_addrs=[recipient.addr_spec])
        except (smtplib.SMTPRecipientsRefused, smtplib.SMTPSenderRefused, smtplib.SMTPDataError) as error:
            sys.exit(f"Mail server declined the test message ({type(error).__name__}).")
        except (OSError, smtplib.SMTPException) as error:
            sys.exit(f"Delivery could not be confirmed ({type(error).__name__}). Check your QA inbox before retrying.")
        print("SMTP accepted the message. Check the QA inbox and spam folder.")
    finally:
        # An SMTP QUIT failure after acceptance does not change the delivery result.
        try:
            client.quit()
        except (OSError, smtplib.SMTPException):
            client.close()



if __name__ == "__main__":
    main()
