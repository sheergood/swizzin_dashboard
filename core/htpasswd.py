#!/usr/bin/env python
"""
Decorator, configuration, and error handler for basic and token
authentication using htpasswd files
"""
from __future__ import absolute_import, unicode_literals
from functools import wraps
import hashlib
import json
import logging

from flask import request, Response, current_app, g, abort, make_response
from authlib.jose import JsonWebSignature as Serializer
from authlib.jose.errors import JoseError
from passlib.apache import HtpasswdFile

from core import authlog


log = logging.getLogger(__name__)  # pylint: disable=invalid-name


class HtPasswdAuth:
    """Configure htpasswd based basic and token authentication."""

    def __init__(self, app=None):
        """Boiler plate extension init with log_level being declared"""
        self.users = HtpasswdFile()
        self.app = app
        if app is not None:
            self.init_app(app)

    def init_app(self, app):
        """
        Find and configure the user database from specified file
        """
        # pylint: disable=inconsistent-return-statements
        app.config.setdefault('FLASK_AUTH_ALL', False)
        app.config.setdefault('FLASK_AUTH_REALM', 'Login Required')
        # Default set to bad file to trigger IOError
        app.config.setdefault('FLASK_HTPASSWD_PATH', '/^^^/^^^')

        # Load up user database
        try:
            self.load_users(app)
        except IOError:
            log.critical(
                'No htpasswd file loaded, please set `FLASK_HTPASSWD`'
                'or `FLASK_HTPASSWD_PATH` environment variable to a '
                'valid apache htpasswd file.'
            )

        # Allow requiring auth for entire app, with pre request method
        @app.before_request
        def require_auth():
            # pylint: disable=unused-variable
            """Pre request processing for enabling full app authentication."""
            if not current_app.config['FLASK_AUTH_ALL']:
                return None
            is_valid, user = self.authenticate()
            if not is_valid:
                return self.auth_failed()
            g.user = user

    def load_users(self, app):
        """
        Load users from configured file.

        Args:
            app (flask.Flask): Flask application to load users from.

        Raises:
            IOError: If the configured htpasswd file does not exist.
        Returns:
            None
        """
        self.users = HtpasswdFile(
            app.config['FLASK_HTPASSWD_PATH']
        )

    def check_basic_auth(self, username, password):
        """
        This function is called to check if a username /
        password combination is valid via the htpasswd file.
        """
        valid = self.users.check_password(
            username, password
        )
        if not valid:
            # logout.html intentionally sends dummy credentials to /login/auth to clear the browser's
            # cached Basic Auth credentials; never log that deliberate logout probe to fail2ban.
            is_logout_probe = (
                request.endpoint == "auth"
                and username == "no user"
                and password == "no password"
            )
            if not is_logout_probe:
                user_ip = request.environ.get('REMOTE_ADDR')
                log.warning('Invalid login from %s at %s'%(username, user_ip))
                try:   # for fail2ban (swizzin-panel jail); never lets a logging problem break the login
                    authlog.failed(user_ip, username, password, current_app.config.get('AUTH_LOG'))
                except Exception:
                    pass
            valid = False
        return (
            valid,
            username
        )

    @staticmethod
    def get_signature():
        """
        Setup crypto sig.
        """
        return Serializer(['HS256'])

    def get_hashhash(self, username):
        """
        Generate a digest of the htpasswd hash
        """
        return hashlib.sha256(
            self.users.get_hash(username)
        ).hexdigest()

    def generate_token(self, username):
        """
        assumes user exists in htpasswd file.

        Return the token for the given user by signing a token of
        the username and a hash of the htpasswd string.
        """
        serializer = self.get_signature()
        payload = json.dumps({
            'username': username,
            'hashhash': self.get_hashhash(username)
        }).encode('utf-8')
        return serializer.serialize_compact(
            {'alg': 'HS256'},
            payload,
            current_app.config['FLASK_SECRET']
        ).decode('UTF-8')

    def check_token_auth(self, token):
        """
        Check to see who this is and if their token gets
        them into the system.
        """
        serializer = self.get_signature()

        try:
            signed = serializer.deserialize_compact(
                token, current_app.config['FLASK_SECRET']
            )
            data = json.loads(signed['payload'].decode('utf-8'))
            if not isinstance(data, dict) or 'username' not in data or 'hashhash' not in data:
                return False, None
        except (JoseError, ValueError, TypeError, KeyError):
            log.warning('Received bad token signature')
            return False, None
        if data['username'] not in self.users.users():
            log.warning(
                'Token auth signed message, but invalid user %s',
                data['username']
            )
            return False, None
        if data['hashhash'] != self.get_hashhash(data['username']):
            log.warning(
                'Token and password do not match, %s '
                'needs to regenerate token',
                data['username']
            )
            return False, None
        return True, data['username']

    @staticmethod
    def auth_failed():
        """
        Sends a 401 response that enables basic auth
        """
        if request.endpoint == "auth":
            r = make_response()
            r.status_code = 401
            r.headers.set('WWW-Authenticate', 'basic realm="{0}"'.format(current_app.config['FLASK_AUTH_REALM']))
            return r
        else:
            return abort(401)

    def authenticate(self):
        """Authenticate user by any means and return either true or false.

        Args:

        Returns:
            tuple (is_valid, username): True is valid user, False if not
        """
        basic_auth = request.authorization
        is_valid = False
        user = None
        if basic_auth and getattr(basic_auth, 'type', 'basic') == 'basic' and basic_auth.username is not None and basic_auth.password is not None:
            is_valid, user = self.check_basic_auth(
                basic_auth.username, basic_auth.password
            )
        else:  # Try token auth
            token = request.headers.get('Authorization', None)
            param_token = request.args.get('access_token')
            if token or param_token:
                if token:
                    # strip scheme prefix (e.g. "token ..." or "Bearer ...")
                    parts = token.split(None, 1)
                    token = parts[1] if len(parts) == 2 else token
                else:
                    # Grab it from query dict instead
                    token = param_token
                log.debug('Received token: %s', token)

                is_valid, user = self.check_token_auth(token)
        return (is_valid, user)

    def required(self, func):
        """
        Decorator function with basic and token authentication handler
        """
        @wraps(func)
        def decorated(*args, **kwargs):
            """
            Actual wrapper to run the auth checks.
            """
            is_valid, user = self.authenticate()
            if not is_valid:
                return self.auth_failed()
            kwargs['user'] = user
            return func(*args, **kwargs)
        return decorated
