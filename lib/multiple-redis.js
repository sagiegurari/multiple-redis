'use strict';

/**
 * Holds connection info configuration.
 *
 * @typedef {Object} ConnectionInfo
 * @param {String} host - The redis host
 * @param {Number} port - The redis port
 */

/**
 * This events is triggered when all redis clients are ready.
 *
 * @event all-ready
 */

//load external modules
const util = require('util');
const EventEmitterEnhancer = require('event-emitter-enhancer');
const debug = util.debuglog('multiple-redis');
const redis = require('redis');
const redisCommands = require('redis-commands');
const asyncLib = require('async');
const redisSubscriptions = new WeakMap();
const redisSubscriptionListeners = new WeakMap();

function getRedisSubscriptionType(command) {
    if (command.charAt(0) === 'p') {
        return 'patterns';
    }

    return (command.charAt(0) === 's') ? 'shardChannels' : 'channels';
}

function getRedisSubscriptionListener(client, wrapper, command, channel, createListener) {
    if (!wrapper) {
        return createListener();
    }

    let clientListeners = redisSubscriptionListeners.get(client);
    if (!clientListeners) {
        clientListeners = new WeakMap();
        redisSubscriptionListeners.set(client, clientListeners);
    }

    let wrapperListeners = clientListeners.get(wrapper);
    if (!wrapperListeners) {
        wrapperListeners = new Map();
        clientListeners.set(wrapper, wrapperListeners);
    }

    let typeListeners = wrapperListeners.get(command);
    if (!typeListeners) {
        typeListeners = new Map();
        wrapperListeners.set(command, typeListeners);
    }

    if (!typeListeners.has(channel)) {
        typeListeners.set(channel, createListener());
    }

    return typeListeners.get(channel);
}

function removeRedisSubscriptionListeners(client, wrapper, command, channels) {
    if (!wrapper) {
        return;
    }

    const clientListeners = redisSubscriptionListeners.get(client);
    const wrapperListeners = clientListeners && clientListeners.get(wrapper);
    if (!wrapperListeners) {
        return;
    }

    const subscriptionCommand = command.replace('un', '');
    const typeListeners = wrapperListeners.get(subscriptionCommand);
    if (!typeListeners) {
        return;
    }

    if (channels === undefined) {
        wrapperListeners.delete(subscriptionCommand);
    } else {
        const channelsToRemove = Array.isArray(channels) ? channels : [channels];
        channelsToRemove.forEach(function removeChannelListener(channel) {
            typeListeners.delete(channel);
        });
    }
}

function updateRedisSubscriptionCounts(client, command, channels) {
    let subscriptions = redisSubscriptions.get(client);
    if (!subscriptions) {
        subscriptions = {
            channels: new Set(),
            patterns: new Set(),
            shardChannels: new Set()
        };
        redisSubscriptions.set(client, subscriptions);
    }

    const subscriptionType = getRedisSubscriptionType(command);
    const currentSubscriptions = subscriptions[subscriptionType];
    const isUnsubscribe = command.indexOf('unsubscribe') !== -1;
    const subscriptionChannels = Array.isArray(channels) ? channels : ((channels === undefined) ? [] : [channels]);

    if (!subscriptionChannels.length) {
        if (isUnsubscribe) {
            currentSubscriptions.clear();
        }

        return [currentSubscriptions.size];
    }

    return subscriptionChannels.map(function updateSubscriptionCount(channel) {
        if (isUnsubscribe) {
            currentSubscriptions.delete(channel);
        } else {
            currentSubscriptions.add(channel);
        }

        return currentSubscriptions.size;
    });
}

function createRawCommandArgs(command, args) {
    const commandArgs = [command.toUpperCase()];
    const addArgument = function addArgument(value, argumentIndex) {
        if (Buffer.isBuffer(value)) {
            commandArgs.push(value);
        } else if (Array.isArray(value)) {
            value.forEach(function addArrayArgument(item) {
                addArgument(item, argumentIndex);
            });
        } else if (value && (typeof value === 'object')) {
            const isMap = value instanceof Map;
            const isPlainObject = !isMap && ((Object.getPrototypeOf(value) === Object.prototype) || (Object.getPrototypeOf(value) === null));
            const isSetOptions = isPlainObject && (command === 'set') && (argumentIndex >= 2);
            const isObjectMap = (isPlainObject || isMap) && (((command === 'mset') && (args.length === 1)) || (((command === 'hset') || (command === 'hmset')) && (argumentIndex === args.length - 1)));
            if (isSetOptions || isObjectMap) {
                const entries = isMap ? Array.from(value.entries()) : Object.entries(value);
                entries.forEach(function addObjectEntry(entry) {
                    const key = entry[0];
                    const entryValue = entry[1];
                    if (isSetOptions && (entryValue === true)) {
                        commandArgs.push(String(key));
                    } else if (isSetOptions && (entryValue === false)) {
                        return;
                    } else {
                        commandArgs.push(Buffer.isBuffer(key) ? key : String(key));
                        commandArgs.push(Buffer.isBuffer(entryValue) ? entryValue : String(entryValue));
                    }
                });
            } else {
                commandArgs.push(String(value));
            }
        } else {
            commandArgs.push(String(value));
        }
    };

    args.forEach(function addCommandArgument(value, index) {
        addArgument(value, index);
    });

    return commandArgs;
}

function transformRedisCommandReply(command, output) {
    if ((command === 'hgetall') && Array.isArray(output)) {
        if (!output.length) {
            return null;
        }

        const entries = [];
        for (let index = 0; index < output.length; index += 2) {
            entries.push([output[index], output[index + 1]]);
        }

        return Object.fromEntries(entries);
    }

    return output;
}

function transformRedisTransactionReply(output, commands) {
    if (!Array.isArray(output)) {
        return output;
    }

    return output.map(function transformReply(reply, index) {
        const command = commands[index];
        return command ? transformRedisCommandReply(command.name, reply) : reply;
    });
}

/**
 * Proxies requests to one or more redis clients.
 *
 * @author Sagie Gur-Ari
 * @class MultiRedisClient
 * @extends {EventEmitter}
 * @public
 * @param {Object} params - The client init params
 * @param {redis[]|redis} [params.clients] - The redis client/s (if not provided, the connection info must be provided instead)
 * @param {ConnectionInfo[]|ConnectionInfo} [params.connectionInfo] - The redis client/s connection info (if not provided, the redis clients must be provided)
 * @param {Object} [params.options] - Used when this client creates the redis clients (see redis module for more details)
 * @param {Number} [params.options.childCommandTimeout=10000] - The per client command timeout
 * @param {Boolean} [params.options.mergeDuplicateEndpoints=true] - True to merge duplicate endpoint configurations and prevent needless redis client connections
 * @param {Boolean} [params.options.forceParallel=false] - Force parallel, even for get commands
 * @fires all-ready
 */
function MultiRedisClient(params) {
    const self = this;

    //call super constructor
    EventEmitterEnhancer.EnhancedEventEmitter.call(self);

    const options = params.options || {};
    self.childCommandTimeout = options.childCommandTimeout || 10000;
    if (self.childCommandTimeout <= 0) {
        self.childCommandTimeout = 10000;
    }

    self.forceParallel = options.forceParallel || false;

    /*jshint camelcase: false*/
    //jscs:disable requireCamelCaseOrUpperCaseIdentifiers
    //disable offline queue to prevent old data in redis clients from being sent
    if (options.enable_offline_queue === undefined) {
        options.enable_offline_queue = false;
    }
    //jscs:enable requireCamelCaseOrUpperCaseIdentifiers
    /*jshint camelcase: true*/

    self.initClients(params, options);
    self.createClients = !params.clients;

    self.resetState();

    //proxy events
    self.setupEventProxy();

    self.setupStateChangeEvents();

    if (self.createClients) {
        self.clients.forEach(function connectClient(client) {
            if (typeof client.connect === 'function') {
                const connection = client.connect();
                if (connection && (typeof connection.catch === 'function')) {
                    connection.catch(function ignoreConnectionError() {
                        return undefined;
                    });
                }
            }
        });
    }
}

//setup MultiRedisClient as an event emitter
util.inherits(MultiRedisClient, EventEmitterEnhancer.EnhancedEventEmitter);

/**
 * True when at least one internal redis client is connected.
 *
 * @member {Boolean}
 * @alias MultiRedisClient.connected
 * @memberof! MultiRedisClient
 * @public
 */
MultiRedisClient.prototype.connected = false;

/**
 * True when all internal redis clients are connected.
 *
 * @member {Boolean}
 * @alias MultiRedisClient.allConnected
 * @memberof! MultiRedisClient
 * @public
 */
MultiRedisClient.prototype.allConnected = false;

/*jshint camelcase: false*/
//jscs:disable requireCamelCaseOrUpperCaseIdentifiers
/**
 * After the ready probe completes, the results from the INFO command are saved in this attribute.
 *
 * @member {Object}
 * @alias MultiRedisClient.server_info
 * @memberof! MultiRedisClient
 * @public
 */
MultiRedisClient.prototype.server_info = null;
//jscs:enable requireCamelCaseOrUpperCaseIdentifiers
/*jshint camelcase: true*/

/**
 * Connects all clients that are not already open.
 *
 * @function
 * @memberof! MultiRedisClient
 * @public
 * @returns {Promise<MultiRedisClient>} The connected multi client
 */
MultiRedisClient.prototype.connect = function connect() {
    const self = this;
    const connections = self.clients.map(function connectClient(client) {
        if ((typeof client.connect !== 'function') || (client.isOpen === true) || (client.connected === true)) {
            return Promise.resolve();
        }

        return Promise.resolve().then(function connectRedisClient() {
            return client.connect();
        });
    });

    return Promise.all(connections).then(function onConnected() {
        return self;
    });
};

/**
 * Gracefully closes all clients.
 *
 * @function
 * @memberof! MultiRedisClient
 * @public
 * @returns {Promise<void>} A promise that resolves when all clients are closed
 */
MultiRedisClient.prototype.close = function close() {
    const closures = this.clients.map(function closeClient(client) {
        const closeClientFunction = (typeof client.close === 'function') ? client.close : client.quit;
        if (typeof closeClientFunction === 'function') {
            return Promise.resolve().then(function closeRedisClient() {
                return closeClientFunction.call(client);
            });
        }

        return Promise.resolve();
    });

    return Promise.all(closures).then(function onClosed() {
        return undefined;
    });
};

/**
 * Immediately destroys all clients.
 *
 * @function
 * @memberof! MultiRedisClient
 * @public
 */
MultiRedisClient.prototype.destroy = function destroy() {
    this.clients.forEach(function destroyClient(client) {
        const destroyClientFunction = (typeof client.destroy === 'function') ? client.destroy : client.disconnect;
        if (typeof destroyClientFunction === 'function') {
            const result = destroyClientFunction.call(client);
            if (result && (typeof result.catch === 'function')) {
                result.catch(function ignoreDisconnectError() {
                    return undefined;
                });
            }
        }
    });
};

/**
 * Internal function to init the multiple redis clients used by this multi client.
 *
 * @function
 * @memberof! MultiRedisClient
 * @private
 * @param {Object} params - The client init params
 * @param {Object} [options] - Used when this client creates the redis clients (see redis module for more details)
 */
MultiRedisClient.prototype.initClients = function (params, options) {
    const self = this;

    if (params.clients) {
        if (Array.isArray(params.clients)) {
            self.clients = params.clients;
        } else {
            self.clients = [
                params.clients
            ];
        }
    } else {
        if (options.mergeDuplicateEndpoints === undefined) {
            options.mergeDuplicateEndpoints = true;
        }

        let connectionInfo = params.connectionInfo;
        if (!Array.isArray(connectionInfo)) {
            connectionInfo = [
                connectionInfo
            ];
        } else if (options.mergeDuplicateEndpoints) {
            connectionInfo = self.getUniqueEndpoints(connectionInfo);
        }

        self.clients = [];
        connectionInfo.forEach(function createSingleClient(info) {
            const clientOptions = Object.assign({}, options);
            const enableOfflineQueue = clientOptions.enable_offline_queue;
            delete clientOptions.enable_offline_queue;
            if ((clientOptions.database === undefined) && (clientOptions.db !== undefined)) {
                clientOptions.database = clientOptions.db;
            }
            delete clientOptions.db;
            if ((clientOptions.password === undefined) && (clientOptions.auth_pass !== undefined)) {
                clientOptions.password = clientOptions.auth_pass;
            }
            delete clientOptions.auth_pass;
            if (clientOptions.disableOfflineQueue === undefined) {
                clientOptions.disableOfflineQueue = enableOfflineQueue !== true;
            }
            clientOptions.socket = Object.assign({}, clientOptions.socket, {
                host: info.host,
                port: info.port
            });

            self.clients.push(redis.createClient(clientOptions));
        });
    }
};

/**
 * Internal function to setup the events proxy from the underlining clients.
 *
 * @function
 * @memberof! MultiRedisClient
 * @private
 */
MultiRedisClient.prototype.setupEventProxy = function () {
    this.proxyEvents(this.clients, [
        'ready',
        'connect',
        'reconnecting',
        'error',
        'end',
        'warning',
        'message',
        'pmessage',
        'message_buffer',
        'pmessage_buffer',
        'subscribe',
        'psubscribe',
        'unsubscribe',
        'punsubscribe'
    ]);
};

/**
 * Internal function to listen to events which can change the client state.
 *
 * @function
 * @memberof! MultiRedisClient
 * @private
 */
MultiRedisClient.prototype.setupStateChangeEvents = function () {
    const self = this;

    self.onAny([
        'connect',
        'error',
        'end'
    ], function runResetState() {
        self.resetState(false);
    });

    self.on('ready', function onReady() {
        self.resetState(true);
    });
};

/**
 * Returns the connection info array without duplicates.
 *
 * @function
 * @memberof! MultiRedisClient
 * @private
 * @param {ConnectionInfo[]} connectionInfo - The redis client/s connection info
 * @returns {ConnectionInfo[]} The connection info array without duplicates
 */
MultiRedisClient.prototype.getUniqueEndpoints = function (connectionInfo) {
    const endpoints = [];

    const keys = {};
    for (let index = 0; index < connectionInfo.length; index++) {
        const key = connectionInfo[index].host + '-' + connectionInfo[index].port;
        if (!keys[key]) {
            keys[key] = true;

            endpoints.push(connectionInfo[index]);
        }
    }

    return endpoints;
};

/**
 * Resets the redis attributes based on the status of the internal redis clients.
 *
 * @function
 * @memberof! MultiRedisClient
 * @private
 * @param {Boolean} [readyEvent=false] - True if triggered due to ready event
 * @example
 * ```js
 * client.on('ready', function onReady() {
 *  client.resetState(true);
 * });
 * ```
 */
MultiRedisClient.prototype.resetState = function (readyEvent) {
    this.connected = false;

    let allConnected = true;
    let allReady = true;
    for (let index = 0; index < this.clients.length; index++) {
        const client = this.clients[index];
        const connected = (client.isOpen === undefined) ? client.connected : client.isOpen;
        const ready = (client.isReady === undefined) ? client.ready : client.isReady;

        if (connected) {
            if (!this.connected) {
                /*jshint camelcase: false*/
                //jscs:disable requireCamelCaseOrUpperCaseIdentifiers
                this.server_info = client.server_info || null;
                //jscs:enable requireCamelCaseOrUpperCaseIdentifiers
                /*jshint camelcase: true*/
            }

            this.connected = true;

            if (!ready) {
                allReady = false;
            }
        } else {
            allConnected = false;
        }
    }

    this.allConnected = allConnected;

    if (readyEvent && this.allConnected && allReady) {
        this.emitAsync('all-ready');
    }
};

/**
 * Creates and returns a wrapper callback function for the command.
 *
 * @function
 * @memberof! MultiRedisClient
 * @private
 * @param {function} callback - The original callback to wrap
 * @param {Object} globalState - holds global command state data
 * @param {Object} clientState - holds client invocation state data
 * @returns {function} The wrapper callback function
 * @example
 * ```js
 * const wrapperCallback = client.createCommandCallback(callback, globalState, clientState);
 * ```
 */
MultiRedisClient.prototype.createCommandCallback = function (callback, globalState, clientState) {
    let timeoutID;

    const onWrappedCallback = function (error, output) {
        if (timeoutID) {
            clearTimeout(timeoutID);
            timeoutID = null;
        }

        if (!clientState.ignore) {
            clientState.ignore = true;
            callback(error, output);
        }
    };

    timeoutID = setTimeout(function timeoutCommand() {
        if (!clientState.ignore) {
            globalState.redisError = new Error('Timeout on running command.');

            onWrappedCallback();
        }
    }, this.childCommandTimeout);

    return onWrappedCallback;
};

/**
 * Invokes the command for the provided client.
 *
 * @function
 * @memberof! MultiRedisClient
 * @private
 * @param {Object} input - The function input
 * @param {Object} input.client - Redis client
 * @param {String} input.command - The redis command (get/set/...)
 * @param {Array} input.args - Command arguments
 * @param {Boolean} input.getCommand - True for a 'get' command, else false
 * @param {Object} input.globalState - holds global command state data
 * @param {Object} input.clientState - holds client invocation state data
 * @param {function} input.callback - The callback function
 * @example
 * ```js
 * client.invokeCommandOnClient({
 *   client: client,
 *   command: 'get',
 *   args: ['my_key'],
 *   getCommand: true,
 *   clientState: clientState,
 *   globalState: globalState,
 *   callback: function(error, output) {
 *     //do something...
 *   }
 * });
 * ```
 */
MultiRedisClient.prototype.invokeCommandOnClient = function (input) {
    const client = input.client;
    const clientState = input.clientState;
    const globalState = input.globalState;
    const callback = input.callback;

    try {
        const onCommandEnd = function onCommandEnd(error, output) {
            if (error) {
                debug('Error while redis command: %s, args: %s, ', input.command, input.args, error.stack);
            } else {
                debug('Redis command: %s, args: %s, output: ', input.command, input.args, output);
            }

            if (!clientState.ignore) {
                if (error) {
                    globalState.redisError = error;
                } else if (output !== undefined) {
                    if (input.getCommand && output) {
                        globalState.done = true;
                    }

                    if ((globalState.redisOutput === undefined) || (globalState.redisOutput === null)) {
                        globalState.redisOutput = output;
                    }
                }

                callback(null, globalState.redisOutput);
            }
        };

        /*jshint camelcase: false*/
        //jscs:disable requireCamelCaseOrUpperCaseIdentifiers
        if (typeof client.send_command === 'function') {
            client.send_command(input.command, input.args, onCommandEnd);
        } else if ((input.command === 'quit') && ((typeof client.quit === 'function') || (typeof client.close === 'function'))) {
            const quitClient = (typeof client.quit === 'function') ? client.quit : client.close;
            Promise.resolve(quitClient.call(client)).then(function onQuit(output) {
                onCommandEnd(null, (output === undefined) ? 'OK' : output);
            }, onCommandEnd);
        } else if (typeof client.sendCommand === 'function') {
            let commandPromise;
            let subscriptionChannels;
            let isSubscription = false;
            let subscriptionOutputs;
            const subscriptionMethods = {
                subscribe: 'subscribe',
                unsubscribe: 'unsubscribe',
                psubscribe: 'pSubscribe',
                punsubscribe: 'pUnsubscribe',
                ssubscribe: 'sSubscribe',
                sunsubscribe: 'sUnsubscribe'
            };
            const subscriptionMethod = subscriptionMethods[input.command];
            if (subscriptionMethod && (typeof client[subscriptionMethod] === 'function')) {
                isSubscription = true;
                subscriptionChannels = input.args.length > 1 ? input.args : input.args[0];
                if (input.command === 'psubscribe') {
                    const patterns = Array.isArray(subscriptionChannels) ? subscriptionChannels : [subscriptionChannels];
                    commandPromise = Promise.all(patterns.map(function subscribeToPattern(pattern) {
                        const listener = getRedisSubscriptionListener(client, input.wrapper, 'psubscribe', pattern, function createPatternListener() {
                            return function onPatternMessage(message, channel) {
                                if (input.wrapper) {
                                    input.wrapper.emit('pmessage', pattern, channel, message);
                                }
                            };
                        });

                        return Promise.resolve(client[subscriptionMethod](pattern, listener));
                    })).then(function onPatternsSubscribed() {
                        subscriptionOutputs = updateRedisSubscriptionCounts(client, input.command, patterns);
                        return subscriptionOutputs[subscriptionOutputs.length - 1];
                    });
                } else {
                    const listener = (input.command === 'subscribe') || (input.command === 'ssubscribe') ? getRedisSubscriptionListener(client, input.wrapper, input.command, null, function createSubscriptionListener() {
                        return function onMessage(message, channel) {
                            if (input.wrapper) {
                                if (input.command === 'ssubscribe') {
                                    input.wrapper.emit('smessage', channel, message);
                                } else {
                                    input.wrapper.emit('message', channel, message);
                                }
                            }
                        };
                    }) : undefined;
                    const subscriptionArgs = (input.command === 'subscribe') || (input.command === 'ssubscribe') ? [subscriptionChannels, listener] : [subscriptionChannels];
                    commandPromise = client[subscriptionMethod].apply(client, subscriptionArgs);
                }
            } else {
                const commandArgs = createRawCommandArgs(input.command, input.args);
                commandPromise = client.sendCommand(commandArgs);
            }

            Promise.resolve(commandPromise).then(function onRawCommand(output) {
                if (isSubscription) {
                    if (input.command !== 'psubscribe') {
                        subscriptionOutputs = updateRedisSubscriptionCounts(client, input.command, subscriptionChannels);
                    }
                    if (input.wrapper) {
                        if (input.command.indexOf('unsubscribe') !== -1) {
                            removeRedisSubscriptionListeners(client, input.wrapper, input.command, subscriptionChannels);
                        }
                        const eventName = input.command;
                        const channelsToEmit = Array.isArray(subscriptionChannels) ? subscriptionChannels : [subscriptionChannels];
                        channelsToEmit.forEach(function emitSubscription(channel, index) {
                            const eventOutput = subscriptionOutputs[index];
                            input.wrapper.emit(eventName, channel, eventOutput);
                        });
                    }
                }
                const commandOutput = (isSubscription && subscriptionOutputs && subscriptionOutputs.length) ? subscriptionOutputs[subscriptionOutputs.length - 1] : transformRedisCommandReply(input.command, output);
                onCommandEnd(null, commandOutput);
            }, onCommandEnd);
        } else {
            throw new Error('Redis client does not support command: ' + input.command);
        }
        //jscs:enable requireCamelCaseOrUpperCaseIdentifiers
        /*jshint camelcase: true*/
    } catch (unhandledError) {
        if (!clientState.ignore) {
            globalState.redisError = unhandledError;
            callback();
        }
    }
};

/**
 * Similar to race but stops on the first valid output.
 *
 * @function
 * @memberof! MultiRedisClient
 * @alias MultiRedisClient.parallelOnFirstValid
 * @private
 * @param {Array} actions - Functions array to invoke
 * @param {function} callback - Invoked on first valid output.
 */
function parallelOnFirstValid(actions, callback) {
    asyncLib.parallel(actions.map(function modifyAction(action) {
        return function onAction(cb) {
            action(function onActionDone(error, value) {
                if (value) {
                    cb(value);
                } else {
                    cb(null, error);
                }
            });
        };
    }), function onParallelDone(value, errors) {
        if (value) {
            callback(null, value);
        } else {
            callback(errors);
        }
    });
}

/**
 * Creates and returns a handler function for the given command.
 *
 * @function
 * @memberof! MultiRedisClient
 * @alias MultiRedisClient.setupPrototype
 * @private
 * @param {String} command - The command to create a handler function for
 * @returns {function} The handler function
 * @example
 * ```js
 * MultiRedisClient.prototype.set = createCommandFunction('set');
 * ```
 */
function createCommandFunction(command) {
    const getCommand = ((command !== 'getset') && (command.indexOf('get') !== -1));
    const runInParallel = !getCommand && (command.indexOf('setnx') === -1);

    return function invokeCommand(args, callback) {
        const self = this;

        if ((!Array.isArray(args)) || (typeof callback !== 'function')) {
            args = Array.prototype.slice.call(arguments, 0);
            if (args.length && (typeof args[args.length - 1] === 'function')) {
                callback = args.pop();
            } else {
                callback = null;
            }
        }

        const globalState = {
            done: false
        };
        let resolvePromise;
        let rejectPromise;
        const commandPromise = callback ? null : new Promise(function createCommandPromise(resolve, reject) {
            resolvePromise = resolve;
            rejectPromise = reject;
        });
        const onRedisFlowEnd = function onRedisFlowEnd() {
            const output = (globalState.redisOutput !== undefined) ? globalState.redisOutput : undefined;
            const error = (output !== undefined) ? null : (globalState.redisError || new Error('Redis command failed.'));
            if (callback) {
                if (output !== undefined) {
                    return callback(null, output);
                }

                return callback(globalState.redisError);
            }

            if (error) {
                rejectPromise(error);
            } else {
                resolvePromise(output);
            }
        };

        const actions = [];
        self.clients.forEach(function runCommandForClient(client) {
            actions.push(function runRedisCommand(asyncCallback) {
                if (globalState.done) {
                    return asyncCallback();
                }

                const clientState = {
                    ignore: false
                };
                asyncCallback = self.createCommandCallback(asyncCallback, globalState, clientState);

                self.invokeCommandOnClient({
                    client,
                    command,
                    args,
                    getCommand,
                    wrapper: self,
                    clientState,
                    globalState,
                    callback: asyncCallback
                });
            });
        });

        if (runInParallel || self.forceParallel) {
            if (getCommand) {
                parallelOnFirstValid(actions, onRedisFlowEnd);
            } else {
                asyncLib.parallel(actions, onRedisFlowEnd);
            }
        } else {
            asyncLib.series(actions, onRedisFlowEnd);
        }

        return callback ? undefined : commandPromise;
    };
}

/**
 * Adds all functions with proxy capabilities.
 *
 * @function
 * @memberof! MultiRedisClient
 * @alias MultiRedisClient.setupPrototype
 * @private
 */
function setupPrototype() {
    const commands = redisCommands.list;

    commands.forEach(function addCommandToPrototype(command) {
        if (command !== 'multi') {
            MultiRedisClient.prototype[command] = createCommandFunction(command);

            MultiRedisClient.prototype[command.toUpperCase()] = MultiRedisClient.prototype[command];
        }
    });
}

setupPrototype();

/**
 * Creates a transaction proxy for all internal redis clients.
 *
 * @function
 * @memberof! MultiRedisClient
 * @public
 * @returns {Object} The transaction proxy
 */
MultiRedisClient.prototype.multi = function multi(commands, options) {
    const transactions = this.clients.map(function createTransaction(client) {
        return client.multi(commands, options);
    });
    const transaction = {};
    const queuedCommands = Array.isArray(commands) ? commands.filter(Array.isArray).map(function mapInitialCommand(command) {
        return {
            name: String(command[0]).toLowerCase(),
            args: command.slice(1)
        };
    }) : [];
    const queuedTransactions = new WeakSet();
    let discarded = false;

    const execute = function execute(method, callback) {
        if (discarded && (method !== 'discard')) {
            const discardedPromise = Promise.resolve('OK');
            if (typeof callback === 'function') {
                discardedPromise.then(function onDiscardedSuccess(output) {
                    callback(null, output);
                }, callback);
            }

            return discardedPromise;
        }

        const executions = transactions.map(function executeTransaction(item) {
            return Promise.resolve().then(function runTransaction() {
                if (!queuedTransactions.has(item)) {
                    queuedCommands.forEach(function queueCommand(command) {
                        if (typeof item.addCommand !== 'function') {
                            throw new Error('Redis transaction does not support command: ' + command.name);
                        }

                        item.addCommand(createRawCommandArgs(command.name, command.args));
                    });
                    queuedTransactions.add(item);
                }

                return item[method]();
            });
        });
        const promise = Promise.allSettled(executions).then(function onTransactionsComplete(results) {
            const successfulResult = results.find(function findSuccessfulResult(result) {
                return result.status === 'fulfilled';
            });

            if (successfulResult) {
                return transformRedisTransactionReply(successfulResult.value, queuedCommands);
            }

            const failedResult = results.find(function findFailedResult(result) {
                return result.status === 'rejected';
            });
            throw failedResult ? failedResult.reason : new Error('No Redis transactions available.');
        });

        if (typeof callback === 'function') {
            promise.then(function onTransactionSuccess(output) {
                callback(null, output);
            }, callback);
        }

        return promise;
    };

    redisCommands.list.forEach(function addTransactionCommand(command) {
        if ((command !== 'multi') && (command !== 'exec') && (command !== 'discard')) {
            transaction[command] = function queueCommand() {
                const args = Array.prototype.slice.call(arguments);
                if (discarded) {
                    throw new Error('Redis transaction has been discarded.');
                }

                queuedCommands.push({
                    name: command,
                    args
                });

                return transaction;
            };
            transaction[command.toUpperCase()] = transaction[command];
        }
    });

    transaction.exec = function exec(callback) {
        return execute('exec', callback);
    };
    transaction.execAsPipeline = function execAsPipeline(callback) {
        return execute('execAsPipeline', callback);
    };
    transaction.discard = function discard(callback) {
        discarded = true;
        queuedCommands.length = 0;
        const promise = Promise.resolve('OK');
        if (typeof callback === 'function') {
            promise.then(function onDiscardSuccess(output) {
                callback(null, output);
            }, callback);
        }

        return promise;
    };

    return transaction;
};

/**
 * Creates and returns a new MultiRedisClient instance.
 *
 * @function
 * @memberof! MultiRedisClient
 * @private
 * @returns {MultiRedisClient} The multiple redis client instance
 */
function create() {
    const args = Array.prototype.slice.call(arguments);

    const params = {};

    if (args.length > 2) {
        throw new Error('Wrong arguments count provided.');
    }

    if (args.length > 0) {
        if (args.length === 2) {
            params.options = args[1];
        }

        let arg = args[0];
        if (Array.isArray(arg)) {
            arg = arg[0];
        }

        if (arg.on && (typeof arg.on === 'function')) { //redis client extends event emitter
            params.clients = args[0];
        } else {
            params.connectionInfo = args[0];
        }
    } else {
        throw new Error('Redis clients/Connection info not provided.');
    }

    return new MultiRedisClient(params);
}

module.exports = {
    /**
     * Creates and returns a new MultiRedisClient instance.
     *
     * @function
     * @memberof! MultiRedisClient
     * @public
     * @param {redis[]|redis} clients - The redis client/s
     * @param {Object} [options] - constious options
     * @param {Number} [options.childCommandTimeout=10000] - The per client command timeout
     * @param {Boolean} [options.forceParallel=false] - Force parallel, even for get commands
     * @returns {MultiRedisClient} The multiple redis client instance
     * @example
     * ```js
     * //create multiple redis clients
     * const redis = require('redis');
     * const client1 = redis.createClient(...);
     * const client2 = redis.createClient(...);
     *
     * //create the wrapper client
     * const MultipleRedis = require('multiple-redis');
     * const multiClient = MultipleRedis.createClient([client1, client2]);
     *
     * multiClient.once('all-ready', function onReady() {
     *   //run any command on the multi client instead of the original clients
     *   multiClient.set('string key', 'string val', callback);
     * });
     * ```
     *
     * @also
     *
     * @function
     * @memberof! MultiRedisClient
     * @public
     * @param {ConnectionInfo[]|ConnectionInfo} connectionInfo - The redis client/s connection info
     * @param {Object} [options] - Used when this client creates the redis clients (see redis module for more details)
     * @param {Number} [options.childCommandTimeout=10000] - The per client command timeout
     * @param {Boolean} [options.mergeDuplicateEndpoints=true] - True to merge duplicate endpoint configurations and prevent needless redis client connections
     * @param {Boolean} [options.forceParallel=false] - Force parallel, even for get commands
     * @returns {MultiRedisClient} The multiple redis client instance
     * @example
     * ```js
     * //create the wrapper client with connection info
     * const MultipleRedis = require('multiple-redis');
     * const multiClient = MultipleRedis.createClient([{
     *   host: 'host1',
     *   port: 6379
     * }, {
     *   host: 'host2',
     *   port: 6379
     * }], options);
     *
     * multiClient.once('all-ready', function onReady() {
     *   //run any command on the multi client instead of the original clients
     *   multiClient.set('string key', 'string val', callback);
     * });
     * ```
     */
    createClient: create
};
