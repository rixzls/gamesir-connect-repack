// GameSir Connect Linux repack — usb-detection shim.
//
// Derived from our RE of the app's usage (main.js): only
// startMonitoring/stopMonitoring/find/registerAdded/registerRemoved and the
// "add" / "remove:<vendorId>" events are consumed. The native detection.node
// (win32-ia32-89 prebuild, NAN/V8 ABI-mismatched on this Electron 13.6.9)
// is replaced by a node-hid poll-and-diff implementation with the same
// event semantics. The native binary is still preferred when it loads.

var index = require('./package.json');
var EventEmitter2 = require('eventemitter2').EventEmitter2;

function isFunction(fn) { return typeof fn === 'function'; }

if (global[index.name] && global[index.name].version === index.version) {
	module.exports = global[index.name];
} else {
	var nativeDetection = null;
	try {
		nativeDetection = require('bindings')('detection.node');
	} catch (e) {
		nativeDetection = null;
	}

	var shim = null;
	if (!nativeDetection) {
		// ---- node-hid polling shim ----
		var nodeHid = require('node-hid');
		var addedCallbacks = [];
		var removedCallbacks = [];
		var known = []; // [{key, device}]
		var timer = null;

		function keyOf(d) {
			return d.vendorId + ':' + d.productId + ':' + (d.serialNumber || '');
		}

		// Native usb-detection delivers libusb-style descriptors (NO usagePage,
		// no path, no interface). The app's add handler runs isSupportedDevice()
		// on the event payload — a node-hid collection entry (e.g. usagePage 12)
		// would fail the 0xFFF0 match and the device would never reconnect after
		// the controller's USB re-enumeration on profile commit. Strip to the
		// libusb shape; the app's own xi() pass re-enumerates all node-hid
		// entries and picks the right collection.
		function toLibUsbShape(d) {
			return {
				vendorId: d.vendorId,
				productId: d.productId,
				serialNumber: d.serialNumber || '',
				deviceName: d.product || '',
				manufacturer: d.manufacturer || '',
				deviceAddress: 0,
				description: d.product || ''
			};
		}

		function scan() {
			var current = [];
			try { current = nodeHid.devices() || []; } catch (e) { current = []; }
			// dedupe by key (node-hid lists one entry per top-level collection)
			var byKey = new Map();
			for (var i = 0; i < current.length; i++) {
				var d = current[i];
				if (!byKey.has(keyOf(d))) byKey.set(keyOf(d), d);
			}
			var nowKeys = new Set(byKey.keys());
			// removals
			for (var r = known.length - 1; r >= 0; r--) {
				if (!nowKeys.has(known[r].key)) {
					var dev = known[r].device;
					known.splice(r, 1);
					removedCallbacks.forEach(function (cb) {
						try { cb(toLibUsbShape(dev)); } catch (e) { /* swallow */ }
					});
				}
			}
			// additions
			byKey.forEach(function (device, key) {
				if (!known.some(function (k) { return k.key === key; })) {
					known.push({ key: key, device: device });
					addedCallbacks.forEach(function (cb) {
						try { cb(toLibUsbShape(device)); } catch (e) { /* swallow */ }
					});
				}
			});
		}

		shim = {
			startMonitoring: function () {
				if (timer) return;
				scan();
				timer = setInterval(scan, 400);
			},
			stopMonitoring: function () {
				if (timer) { clearInterval(timer); timer = null; }
				known = [];
			},
			registerAdded: function (cb) { if (isFunction(cb)) addedCallbacks.push(cb); },
			registerRemoved: function (cb) { if (isFunction(cb)) removedCallbacks.push(cb); },
			find: function (vid, pid, callback) {
				var devices;
				try { devices = nodeHid.devices() || []; } catch (e) { devices = []; }
				var out = devices.filter(function (d) {
					return (vid === undefined || d.vendorId === vid) &&
					       (pid === undefined || d.productId === pid);
				});
				if (isFunction(callback)) callback(null, out);
				return Promise.resolve(out);
			}
		};
	}

	var detection = nativeDetection || shim;

	var detector = new EventEmitter2({
		wildcard: true,
		delimiter: ':',
		maxListeners: 1000 // default would be 10!
	});

	detector.find = function (vid, pid, callback) {
		// Suss out the optional parameters
		if (isFunction(vid) && !pid && !callback) {
			callback = vid;
			vid = undefined;
		} else if (isFunction(pid) && !callback) {
			callback = pid;
			pid = undefined;
		}

		return new Promise(function (resolve, reject) {
			if (nativeDetection) {
				var args = [];
				if (vid) args = args.concat(vid);
				if (pid) args = args.concat(pid);
				args = args.concat(function (err, devices) {
					if (callback) callback.call(callback, err, devices);
					if (err) { reject(err); return; }
					resolve(devices);
				});
				nativeDetection.find.apply(nativeDetection, args);
			} else {
				shim.find(vid, pid, function (err, devices) {
					if (callback) callback.call(callback, err, devices);
					if (err) { reject(err); return; }
					resolve(devices);
				});
			}
		});
	};

	if (nativeDetection) {
		detection.registerAdded(function (device) {
			detector.emit('add', device);
		});

		detection.registerRemoved(function (device) {
			detector.emit('remove:' + device.vendorId, device);
			detector.emit('remove', device);
		});

		detector.startMonitoring = function () {
			detection.startMonitoring();
		};

		detector.stopMonitoring = function () {
			detection.stopMonitoring();
		};
	} else {
		// shim: route callbacks to events directly
		addedCallbacks.push(function (device) { detector.emit('add', device); });
		removedCallbacks.push(function (device) {
			detector.emit('remove:' + device.vendorId, device);
			detector.emit('remove', device);
		});

		detector.startMonitoring = function () {
			// re-arm callbacks then start (idempotent)
			shim.startMonitoring();
		};

		detector.stopMonitoring = function () {
			shim.stopMonitoring();
		};
	}

	detector.version = index.version;
	global[index.name] = detector;

	module.exports = detector;
}