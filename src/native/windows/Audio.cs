// The volume of the default speakers, read and set through Windows' Core Audio (the master volume and the mute switch),
// so that "mute" can look at the state first and "set" is exact. Only the calls Buddy needs are named; the others are
// there as placeholders, as they must be: a COM interface is called by the place of each method in its table.

using System;
using System.Runtime.InteropServices;

namespace BuddyHelper
{
    static class Audio
    {
        [ComImport, Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")]
        class MMDeviceEnumeratorObject
        {
        }

        [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDeviceEnumerator
        {
            [PreserveSig] int EnumAudioEndpoints(int dataFlow, uint stateMask, out IntPtr devices);
            [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice device);
        }

        [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IMMDevice
        {
            [PreserveSig] int Activate(ref Guid iid, uint classContext, IntPtr parameters, [MarshalAs(UnmanagedType.IUnknown)] out object endpoint);
        }

        [ComImport, Guid("5CDF2C82-841E-4546-9722-0CF74078229A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        interface IAudioEndpointVolume
        {
            [PreserveSig] int RegisterControlChangeNotify(IntPtr notify);
            [PreserveSig] int UnregisterControlChangeNotify(IntPtr notify);
            [PreserveSig] int GetChannelCount(out uint count);
            [PreserveSig] int SetMasterVolumeLevel(float level, ref Guid context);
            [PreserveSig] int SetMasterVolumeLevelScalar(float level, ref Guid context);
            [PreserveSig] int GetMasterVolumeLevel(out float level);
            [PreserveSig] int GetMasterVolumeLevelScalar(out float level);
            [PreserveSig] int SetChannelVolumeLevel(uint channel, float level, ref Guid context);
            [PreserveSig] int SetChannelVolumeLevelScalar(uint channel, float level, ref Guid context);
            [PreserveSig] int GetChannelVolumeLevel(uint channel, out float level);
            [PreserveSig] int GetChannelVolumeLevelScalar(uint channel, out float level);
            [PreserveSig] int SetMute([MarshalAs(UnmanagedType.Bool)] bool mute, ref Guid context);
            [PreserveSig] int GetMute([MarshalAs(UnmanagedType.Bool)] out bool mute);
        }

        static readonly Guid EndpointVolumeId = new Guid("5CDF2C82-841E-4546-9722-0CF74078229A");
        const int Render = 0; // eRender: the speakers
        const int Multimedia = 1; // eMultimedia
        const uint ClassContextAll = 23;

        static IAudioEndpointVolume Open()
        {
            var enumerator = (IMMDeviceEnumerator)new MMDeviceEnumeratorObject();
            IMMDevice device;
            Check(enumerator.GetDefaultAudioEndpoint(Render, Multimedia, out device));
            Guid id = EndpointVolumeId;
            object endpoint;
            Check(device.Activate(ref id, ClassContextAll, IntPtr.Zero, out endpoint));
            return (IAudioEndpointVolume)endpoint;
        }

        static void Check(int result)
        {
            if (result < 0) throw new InvalidOperationException("Core Audio said " + result);
        }

        /// The volume now, from 0 to 100, and whether the speakers are muted.
        public static void Read(out int level, out bool muted)
        {
            IAudioEndpointVolume volume = Open();
            float scalar;
            Check(volume.GetMasterVolumeLevelScalar(out scalar));
            Check(volume.GetMute(out muted));
            level = (int)Math.Round(scalar * 100);
        }

        /// Changes the speakers. `change` is up, down, mute, unmute or set (with `level` from 0 to 100), as the volume command
        /// says. Raising the volume unmutes, as the volume keys do. Answers the state after.
        public static void Apply(string change, int level, out int now, out bool muted)
        {
            IAudioEndpointVolume volume = Open();
            Guid context = Guid.Empty;
            float scalar;
            Check(volume.GetMasterVolumeLevelScalar(out scalar));
            Check(volume.GetMute(out muted));
            switch (change)
            {
                case "up":
                    scalar = Math.Min(1f, scalar + 0.12f); // 12 percent, as the Mac's
                    Check(volume.SetMasterVolumeLevelScalar(scalar, ref context));
                    if (muted) Check(volume.SetMute(false, ref context));
                    muted = false;
                    break;
                case "down":
                    scalar = Math.Max(0f, scalar - 0.12f);
                    Check(volume.SetMasterVolumeLevelScalar(scalar, ref context));
                    break;
                case "mute":
                    if (!muted) Check(volume.SetMute(true, ref context));
                    muted = true;
                    break;
                case "unmute":
                    if (muted) Check(volume.SetMute(false, ref context));
                    muted = false;
                    break;
                default:
                    scalar = Math.Max(0, Math.Min(100, level)) / 100f;
                    Check(volume.SetMasterVolumeLevelScalar(scalar, ref context));
                    if (muted && level > 0)
                    {
                        Check(volume.SetMute(false, ref context));
                        muted = false;
                    }
                    break;
            }
            now = (int)Math.Round(scalar * 100);
        }
    }
}
