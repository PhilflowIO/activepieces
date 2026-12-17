# pieces-nextcloud

Nextcloud piece: unified search across all search providers, files (list a folder, read a file, upload with chunked upload above 10 MB, create folders), public share links with expiry and optional password, Deck (boards, columns, cards: create, update, move, assign, comment), Talk (list conversations, read messages, send a message or a reply), the Forum app (categories, threads, posts, reply) and Notes (create, append). Polling triggers for a new file in a folder, a new Deck card and a new Talk message.

Connects with the server address, the user name and an app password, so it acts with exactly the rights of that user and needs no admin. There are no delete actions. Every action is classified as a read or a write; reads only send GET, PROPFIND or SEARCH requests and never change a read marker.
