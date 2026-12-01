package Plugins::HomeRemote::Plugin;

# Short web addresses for the Home Music remote:
#   http://<LMS>:9000/tv      -> the TV screen    (/plugins/HomeRemote/html/tv.html)
#   http://<LMS>:9000/remote  -> the phone remote (/plugins/HomeRemote/html/index.html)
#   http://<LMS>:9000/share   -> addresses with QR codes (/plugins/HomeRemote/html/share.html)
# Anything after ? is kept, so /tv?room=Kitchen works. The pages themselves are plain files in HTML/;
# this module only adds the redirects. LMS matches raw-function paths exactly, so nothing else is caught.

use strict;

use Slim::Web::HTTP;
use Slim::Web::Pages;

my %SHORT = (
	tv     => 'tv.html',
	remote => 'index.html',
	share  => 'share.html',
);

sub initPlugin {
	my $class = shift;

	foreach my $name (keys %SHORT) {
		my $page    = $SHORT{$name};
		my $handler = sub { _redirect($page, @_) };
		Slim::Web::Pages->addRawFunction("/$name",  $handler);
		Slim::Web::Pages->addRawFunction("/$name/", $handler);
	}
}

sub getDisplayName { 'PLUGIN_HOMEREMOTE' }

sub shutdownPlugin { }

sub _redirect {
	my ($page, $httpClient, $response) = @_;

	my $query = eval { $response->request->uri->query };
	my $to = '/plugins/HomeRemote/html/' . $page . ((defined $query && length $query) ? '?' . $query : '');

	$response->code(302);
	$response->header('Location'       => $to);
	$response->header('Cache-Control'  => 'no-cache');
	$response->header('Content-Length' => 0);
	$response->content_type('text/html');

	Slim::Web::HTTP::addHTTPResponse($httpClient, $response, \'', 1, 0);
}

1;
