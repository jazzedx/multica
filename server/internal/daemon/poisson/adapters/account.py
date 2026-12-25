"""The requester's domain login and the service token the server cached for it."""
import re

_TOKEN = re.compile(r'[\x21-\x7e]{1,16384}')


def valid_token(token):
    return type(token) is str and _TOKEN.fullmatch(token) is not None


class Account:
    def __init__(self, username, secret, token=None):
        self.username, self.secret, self.token = username, secret, token
        self.issued = None

    def issue(self, token):
        """Use a newly issued token; the server caches it for the next call."""
        if not valid_token(token):
            raise ValueError('Invalid service token')
        self.token = self.issued = token
