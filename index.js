require('dotenv').config();

const path = require('node:path');
const { spawn } = require('node:child_process');

const {
    Client,
    GatewayIntentBits,
    PermissionFlagsBits
} = require('discord.js');

const {
    joinVoiceChannel,
    AudioPlayerStatus,
    createAudioPlayer,
    createAudioResource,
    StreamType
} = require('@discordjs/voice');

const play = require('play-dl');
const ffmpegPath = require('ffmpeg-static');

const ytDlpPath = path.join(__dirname, '.venv', 'bin', 'yt-dlp');
const spotifyClientId = process.env.SPOTIFY_CLIENT_ID;
const spotifyClientSecret = process.env.SPOTIFY_CLIENT_SECRET;

function getVoiceDependencyError() {
    try {
        require.resolve('@discordjs/opus');
    } catch (opusError) {
        try {
            require.resolve('opusscript');
        } catch (opusscriptError) {
            return 'Missing Opus dependency. Install `@discordjs/opus` or `opusscript`.';
        }
    }

    try {
        require.resolve('sodium-native');
    } catch (sodiumError) {
        try {
            require.resolve('tweetnacl');
        } catch (tweetnaclError) {
            return 'Missing encryption dependency. Install `sodium-native` or `tweetnacl`.';
        }
    }

    return null;
}

function isHttpUrl(value) {
    return /^https?:\/\//i.test(value);
}

function isSpotifyUrl(value) {
    return /(?:https?:\/\/)?(?:open\.)?spotify\.com\//i.test(value) || /^spotify:/i.test(value);
}

function parseCommand(messageContent) {
    const trimmed = messageContent.trim();

    if (!trimmed.startsWith('!')) {
        return null;
    }

    const [name, ...args] = trimmed.slice(1).split(/\s+/);

    return {
        name: name.toLowerCase(),
        args
    };
}

function getCommandArgumentText(args, startIndex = 0) {
    return args.slice(startIndex).join(' ').trim();
}

async function requirePermission(message, permission) {
    if (!message.member.permissions.has(permission)) {
        await message.reply('You do not have permission to use this command.');
        return false;
    }

    return true;
}

function formatSpotifyTrackQuery(track) {
    const artists = Array.isArray(track.artists) ? track.artists.map((artist) => artist.name).filter(Boolean) : [];
    return [track.name, artists.join(' ')].filter(Boolean).join(' ').trim();
}

async function ensureSpotifyToken() {
    if (!spotifyClientId || !spotifyClientSecret) {
        throw new Error('Spotify support requires SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in .env');
    }

    if (!play.is_expired()) {
        return;
    }

    await play.setToken({
        spotify: {
            client_id: spotifyClientId,
            client_secret: spotifyClientSecret,
            market: 'US'
        }
    });
}

const client = new Client({
    intents: [
        GatewayIntentBits.Guilds,
        GatewayIntentBits.GuildVoiceStates,
        GatewayIntentBits.GuildMessages,
        GatewayIntentBits.GuildMembers,
        GatewayIntentBits.MessageContent
    ]
});

const player = createAudioPlayer();
let currentConnection = null;
let activeProcesses = [];
let musicQueue = [];
let currentTrack = null;
let currentTextChannel = null;
let currentVoiceChannel = null;
let isAdvancingQueue = false;

function cleanupPlayback() {
    for (const process of activeProcesses) {
        if (process && !process.killed) {
            process.kill('SIGKILL');
        }
    }

    activeProcesses = [];

    if (currentConnection) {
        currentConnection.destroy();
        currentConnection = null;
    }
}

function clearQueue() {
    musicQueue = [];
    currentTrack = null;
    currentTextChannel = null;
    currentVoiceChannel = null;
}

async function resolveQueueItem(item) {
    if (item.type === 'youtube-url') {
        return {
            playbackUrl: item.url,
            displayTitle: item.title || item.url
        };
    }

    if (item.type === 'search') {
        const searchResult = await play.search(item.query, {
            limit: 1,
            source: {
                youtube: 'video'
            }
        });

        if (!searchResult || searchResult.length === 0 || !searchResult[0].url) {
            throw new Error(`No playable result found for "${item.title || item.query}"`);
        }

        return {
            playbackUrl: searchResult[0].url,
            displayTitle: searchResult[0].title || item.title || item.query
        };
    }

    throw new Error('Unsupported queue item');
}

async function playNextInQueue() {
    if (isAdvancingQueue || musicQueue.length === 0 || !currentVoiceChannel || !currentTextChannel) {
        return;
    }

    isAdvancingQueue = true;

    try {
        const nextItem = musicQueue.shift();
        const dependencyError = getVoiceDependencyError();

        if (dependencyError) {
            throw new Error(dependencyError);
        }

        cleanupPlayback();

        const resolvedTrack = await resolveQueueItem(nextItem);
        const connection = joinVoiceChannel({
            channelId: currentVoiceChannel.id,
            guildId: currentVoiceChannel.guild.id,
            adapterCreator: currentVoiceChannel.guild.voiceAdapterCreator
        });

        currentConnection = connection;
        currentTrack = {
            title: resolvedTrack.displayTitle
        };

        const ytDlp = spawn(ytDlpPath, [
            '-f', 'bestaudio',
            '-o', '-',
            '--no-playlist',
            resolvedTrack.playbackUrl
        ], {
            stdio: ['ignore', 'pipe', 'pipe']
        });

        const ffmpeg = spawn(ffmpegPath, [
            '-i', 'pipe:0',
            '-f', 's16le',
            '-ar', '48000',
            '-ac', '2',
            'pipe:1'
        ], {
            stdio: ['pipe', 'pipe', 'pipe']
        });

        activeProcesses = [ytDlp, ffmpeg];

        ytDlp.stdout.pipe(ffmpeg.stdin);

        ffmpeg.stdin.on('error', (error) => {
            if (error.code !== 'EPIPE') {
                console.error('ffmpeg stdin error:', error);
            }
        });

        ytDlp.stderr.on('data', (chunk) => {
            console.error(`yt-dlp: ${chunk}`);
        });

        ffmpeg.stderr.on('data', (chunk) => {
            console.error(`ffmpeg: ${chunk}`);
        });

        ytDlp.on('error', (error) => {
            console.error('yt-dlp process error:', error);
        });

        ffmpeg.on('error', (error) => {
            console.error('ffmpeg process error:', error);
        });

        const resource = createAudioResource(ffmpeg.stdout, {
            inputType: StreamType.Raw
        });

        player.play(resource);
        connection.subscribe(player);

        await currentTextChannel.send(`🎵 Now Playing: ${resolvedTrack.displayTitle}`);
    } catch (error) {
        console.error(error);

        if (currentTextChannel) {
            await currentTextChannel.send(`Error playing music: ${error.message}`);
        }

        currentTrack = null;
        cleanupPlayback();

        if (musicQueue.length > 0) {
            void playNextInQueue();
        } else {
            clearQueue();
        }
    } finally {
        isAdvancingQueue = false;
    }
}

client.once('clientReady', () => {
    console.log(`Logged in as ${client.user.tag}`);

    if (!spotifyClientId || !spotifyClientSecret) {
        console.warn('Spotify support disabled: set SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in .env');
        return;
    }

    void ensureSpotifyToken()
        .then(() => console.log('Spotify API ready'))
        .catch((error) => console.error('Failed to initialize Spotify:', error.message));
});

player.on('error', (error) => {
    console.error('Audio player error:', error);
    currentTrack = null;
    cleanupPlayback();
    if (musicQueue.length > 0) {
        void playNextInQueue();
    }
});

player.on(AudioPlayerStatus.Idle, () => {
    currentTrack = null;
    cleanupPlayback();
    if (musicQueue.length > 0) {
        void playNextInQueue();
    } else {
        clearQueue();
    }
});

client.on('messageCreate', async (message) => {

    if (message.author.bot) return;

    const command = parseCommand(message.content);

    if (!command) return;

    if (command.name === 'kick') {
        if (!await requirePermission(message, PermissionFlagsBits.KickMembers)) return;

        const target = message.mentions.members.first();
        const reason = getCommandArgumentText(command.args, target ? 1 : 0) || 'No reason provided';

        if (!target) {
            return message.reply('Mention a member to kick.');
        }

        if (!target.kickable) {
            return message.reply('I cannot kick that member.');
        }

        await target.kick(reason);
        return message.reply(`Kicked ${target.user.tag}. Reason: ${reason}`);
    }

    if (command.name === 'ban') {
        if (!await requirePermission(message, PermissionFlagsBits.BanMembers)) return;

        const target = message.mentions.members.first();
        const reason = getCommandArgumentText(command.args, target ? 1 : 0) || 'No reason provided';

        if (!target) {
            return message.reply('Mention a member to ban.');
        }

        if (!target.bannable) {
            return message.reply('I cannot ban that member.');
        }

        await target.ban({ reason });
        return message.reply(`Banned ${target.user.tag}. Reason: ${reason}`);
    }

    if (command.name === 'mute') {
        if (!await requirePermission(message, PermissionFlagsBits.ModerateMembers)) return;

        const target = message.mentions.members.first();
        const minutes = Number(command.args[target ? 1 : 0]);
        const reason = getCommandArgumentText(command.args, target ? 2 : 1) || 'No reason provided';

        if (!target) {
            return message.reply('Mention a member to mute.');
        }

        if (!Number.isFinite(minutes) || minutes <= 0) {
            return message.reply('Provide mute duration in minutes. Example: `!mute @user 10 spam`');
        }

        await target.timeout(minutes * 60 * 1000, reason);
        return message.reply(`Muted ${target.user.tag} for ${minutes} minute(s).`);
    }

    if (command.name === 'unmute') {
        if (!await requirePermission(message, PermissionFlagsBits.ModerateMembers)) return;

        const target = message.mentions.members.first();

        if (!target) {
            return message.reply('Mention a member to unmute.');
        }

        await target.timeout(null);
        return message.reply(`Unmuted ${target.user.tag}.`);
    }

    if (command.name === 'purge') {
        if (!await requirePermission(message, PermissionFlagsBits.ManageMessages)) return;

        const count = Number(command.args[0]);

        if (!Number.isInteger(count) || count < 1 || count > 100) {
            return message.reply('Provide a number between 1 and 100. Example: `!purge 20`');
        }

        const deleted = await message.channel.bulkDelete(count, true);
        return message.channel.send(`Deleted ${deleted.size} message(s).`);
    }

    if (command.name === 'lock') {
        if (!await requirePermission(message, PermissionFlagsBits.ManageChannels)) return;

        await message.channel.permissionOverwrites.edit(message.guild.roles.everyone, {
            SendMessages: false
        });

        return message.reply('Channel locked.');
    }

    if (command.name === 'unlock') {
        if (!await requirePermission(message, PermissionFlagsBits.ManageChannels)) return;

        await message.channel.permissionOverwrites.edit(message.guild.roles.everyone, {
            SendMessages: null
        });

        return message.reply('Channel unlocked.');
    }

    if (command.name === 'say') {
        if (!await requirePermission(message, PermissionFlagsBits.ManageMessages)) return;

        const text = getCommandArgumentText(command.args);

        if (!text) {
            return message.reply('Provide text for me to send.');
        }

        await message.delete().catch(() => null);
        return message.channel.send(text);
    }

    if (command.name === 'play') {
        let replied = false;

        const replyOnce = async (content) => {
            if (replied) return;
            replied = true;
            await message.reply(content);
        };

        try {
            const query = getCommandArgumentText(command.args);

            if (!query) {
                return replyOnce('Please enter a song name, YouTube/SoundCloud URL, or Spotify link.');
            }

            if (!message.member.voice.channel) {
                return replyOnce('Join a voice channel first!');
            }

            if (isSpotifyUrl(query) && (!spotifyClientId || !spotifyClientSecret)) {
                return replyOnce('Spotify links need SPOTIFY_CLIENT_ID and SPOTIFY_CLIENT_SECRET in .env. See README.md for setup.');
            }

            const queueItems = [];

            if (isHttpUrl(query) || isSpotifyUrl(query)) {
                const urlType = await play.validate(query);

                if (urlType === 'sp_playlist' || urlType === 'sp_album') {
                    await ensureSpotifyToken();

                    const spotifyCollection = await play.spotify(query);
                    const tracks = await spotifyCollection.all_tracks();
                    const collectionLabel = urlType === 'sp_album' ? 'album' : 'playlist';

                    if (!tracks.length) {
                        return replyOnce(`No tracks found in that Spotify ${collectionLabel}.`);
                    }

                    for (const track of tracks) {
                        const trackQuery = formatSpotifyTrackQuery(track);

                        if (trackQuery) {
                            queueItems.push({
                                type: 'search',
                                query: trackQuery,
                                title: track.name
                            });
                        }
                    }

                    if (!queueItems.length) {
                        return replyOnce(`No playable tracks found in that Spotify ${collectionLabel}.`);
                    }

                    currentTextChannel = message.channel;
                    currentVoiceChannel = message.member.voice.channel;
                    musicQueue.push(...queueItems);

                    if (!currentTrack && player.state.status !== AudioPlayerStatus.Playing && player.state.status !== AudioPlayerStatus.Buffering) {
                        void playNextInQueue();
                    }

                    return replyOnce(`Queued ${queueItems.length} track(s) from Spotify ${collectionLabel}.`);
                }

                if (urlType === 'sp_track') {
                    await ensureSpotifyToken();

                    const spotifyTrack = await play.spotify(query);
                    const trackQuery = formatSpotifyTrackQuery(spotifyTrack);

                    if (!trackQuery) {
                        return replyOnce('Could not resolve that Spotify track.');
                    }

                    queueItems.push({
                        type: 'search',
                        query: trackQuery,
                        title: spotifyTrack.name
                    });
                } else if (urlType && (urlType.startsWith('yt_') || urlType.startsWith('so_'))) {
                    queueItems.push({
                        type: 'youtube-url',
                        url: query,
                        title: query
                    });
                } else {
                    return replyOnce('That URL is not supported. Use a YouTube, SoundCloud, or Spotify link.');
                }
            } else {
                queueItems.push({
                    type: 'search',
                    query,
                    title: query
                });
            }

            currentTextChannel = message.channel;
            currentVoiceChannel = message.member.voice.channel;
            musicQueue.push(...queueItems);

            if (!currentTrack && player.state.status !== AudioPlayerStatus.Playing && player.state.status !== AudioPlayerStatus.Buffering) {
                void playNextInQueue();
                return replyOnce(`Queued: ${queueItems[0].title}`);
            }

            return replyOnce(`Added to queue: ${queueItems[0].title}`);
        } catch (err) {
            console.error(err);

            if (!replied) {
                await message.reply(`Error playing music: ${err.message}`);
            }
        }
    }

    // stop command
    if (command.name === 'stop') {
        cleanupPlayback();
        clearQueue();
        player.stop();
        message.reply('Music stopped!');
    }
});

client.login(process.env.TOKEN);
