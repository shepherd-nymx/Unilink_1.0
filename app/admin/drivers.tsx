import PageSkeleton from '@/components/PageSkeleton';
import { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  ScrollView,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Linking,
  Modal,
  Animated,
  Platform,
} from 'react-native';
import { useRouter } from 'expo-router';
import { supabase } from '@/lib/supabase';
import { ArrowLeft, Plus, Truck, CreditCard as Edit2, CreditCard, Trash2, CircleCheck as CheckCircle, Circle as XCircle, School, Key, RefreshCw, ShieldCheck, ShieldAlert, Ban, Calendar, Clock, MessageCircle } from 'lucide-react-native';
import { A } from '@/lib/admin-theme';
import { getDriverContactToken } from '@/lib/admin-driver-contacts';
import { formatDriverRegistrationDate } from '@/lib/driver-registration-date';
import { normalizeWhatsAppNumber } from '@/lib/whatsapp-number';
import { ConnectionBadge } from '@/components/ConnectionBadge';

type Driver = {
  id: string;
  phone_number: string;
  full_name: string;
  location: string;
  current_key: string | null;
  key_expires_at: string | null;
  is_available: boolean;
  delivery_type: string | string[];
  payment_methods: string[];
  created_at: string | null;
  approval_status: 'pending' | 'approved' | 'rejected';
  email?: string;
  address?: string;
  vehicle_type?: string;
  vehicle_registration?: string;
  national_id?: string;
  national_id_photo_url?: string | null;
  rejection_reason?: string;
  university_id?: string;
  subscription_status?: 'active' | 'expired' | 'suspended' | null;
  subscription_start?: string | null;
  subscription_expiry?: string | null;
  suspended?: boolean;
  suspended_at?: string | null;
  universities?: { name: string };
};

export default function ManageDrivers() {
  const router = useRouter();
  const [drivers, setDrivers] = useState<Driver[]>([]);
  const [driverContacts, setDriverContacts] = useState<Record<string, string>>({});
  const [contactAccess, setContactAccess] = useState<'loading' | 'granted' | 'sign-in' | 'error'>('loading');
  const [universities, setUniversities] = useState<Array<{ id: string; name: string }>>([]);
  const [selectedUniversityFilter, setSelectedUniversityFilter] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [connState, setConnState] = useState<'connecting' | 'connected' | 'disconnected' | 'error'>('connecting');
  const [showModal, setShowModal] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editingDriver, setEditingDriver] = useState<Driver | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [driverToDelete, setDriverToDelete] = useState<Driver | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [activeTab, setActiveTab] = useState<'pending' | 'approved' | 'rejected' | 'eligibility'>('pending');
  const [showApprovalModal, setShowApprovalModal] = useState(false);
  const [driverToApprove, setDriverToApprove] = useState<Driver | null>(null);
  const [approving, setApproving] = useState(false);
  const [rejectionReason, setRejectionReason] = useState('');
  const [showIdPhotoModal, setShowIdPhotoModal] = useState(false);
  const [idPhotoUrl, setIdPhotoUrl] = useState<string | null>(null);
  const [eligibilityMap, setEligibilityMap] = useState<Record<string, boolean>>({});

  const [formData, setFormData] = useState({
    phoneNumber: '',
    fullName: '',
    location: '',
    deliveryTypes: [] as string[],
    paymentMethods: [] as string[],
  });

  const fadeAnim = useRef(new Animated.Value(0)).current;
  const slideAnim = useRef(new Animated.Value(20)).current;

  useEffect(() => {
    loadUniversities();
    loadDrivers();
    Animated.parallel([
      Animated.timing(fadeAnim, { toValue: 1, duration: 400, useNativeDriver: true }),
      Animated.timing(slideAnim, { toValue: 0, duration: 400, useNativeDriver: true }),
    ]).start();

    const channel = supabase
      .channel('admin-drivers-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'drivers' }, () => loadDrivers())
      .subscribe((status) => {
        if (status === 'SUBSCRIBED') setConnState('connected');
        else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') { setConnState('error'); setTimeout(() => loadDrivers(), 2000); }
        else if (status === 'CLOSED') setConnState('disconnected');
      });

    return () => { supabase.removeChannel(channel); };
  }, []);

  useEffect(() => {
    loadDrivers();
  }, [activeTab, selectedUniversityFilter]);

  useEffect(() => {
    if (activeTab !== 'eligibility') return;
    const approved = drivers.filter(d => d.approval_status === 'approved');
    Promise.all(
      approved.map(async (d) => {
        const { data, error } = await supabase.rpc('is_driver_eligible', { p_driver_id: d.id });
        return { id: d.id, eligible: error ? false : Boolean(data) };
      })
    ).then((results) => {
      const map: Record<string, boolean> = {};
      results.forEach((r) => { map[r.id] = r.eligible; });
      setEligibilityMap(map);
    });
  }, [activeTab, drivers]);

  const loadDrivers = async () => {
    try {
      let query = supabase
        .from('drivers')
        .select('*, subscription_status, subscription_start, subscription_expiry, suspended, suspended_at, universities!drivers_university_id_fkey(name)')
        .order('created_at', { ascending: false, nullsFirst: false });

      if (selectedUniversityFilter) {
        query = query.eq('university_id', selectedUniversityFilter);
      }

      const { data, error: dbError } = await query;

      if (dbError) throw dbError;
      const rows = data || [];
      setDrivers(rows);
      const token = getDriverContactToken();
      if (!token) {
        setDriverContacts({});
        setContactAccess('sign-in');
        return;
      }
      const { data: contacts, error: contactError } = await supabase.rpc('driver_application_whatsapp', {
        p_token: token,
        p_driver_ids: rows.map(driver => driver.id),
      });
      if (getDriverContactToken() !== token) return;
      if (contactError) {
        setDriverContacts({});
        setContactAccess(contactError.code === '42501' ? 'sign-in' : 'error');
        return;
      }
      setDriverContacts(Object.fromEntries((contacts ?? []).map(
        (contact: { driver_id: string; whatsapp_number: string }) => [contact.driver_id, contact.whatsapp_number]
      )));
      setContactAccess('granted');
    } catch (err: any) {
      setError(err.message || 'Failed to load drivers');
    } finally {
      setLoading(false);
    }
  };

  const loadUniversities = async () => {
    try {
      const { data, error } = await supabase
        .from('universities')
        .select('id, name')
        .order('name');

      if (error) throw error;
      setUniversities(data || []);
    } catch (err: any) {
      console.error('Failed to load universities:', err);
    }
  };

  const generateMonthlyKey = () => {
    return Math.random().toString(36).substring(2, 10).toUpperCase();
  };

  const addDriver = async () => {
    if (!formData.phoneNumber || !formData.fullName || !formData.location) {
      setError('Please fill in all fields');
      return;
    }

    setAdding(true);
    setError('');

    try {
      const monthlyKey = generateMonthlyKey();
      const expiresAt = new Date();
      expiresAt.setMonth(expiresAt.getMonth() + 1);

      const { error: dbError } = await supabase.from('drivers').insert({
        phone_number: formData.phoneNumber,
        full_name: formData.fullName,
        location: formData.location,
        current_key: monthlyKey,
        key_expires_at: expiresAt.toISOString(),
        delivery_type: ['walking'],
        payment_methods: ['pay_on_delivery'],
      });

      if (dbError) throw dbError;

      setShowModal(false);
      setFormData({ phoneNumber: '', fullName: '', location: '', deliveryTypes: [], paymentMethods: [] });
      loadDrivers();
    } catch (err: any) {
      setError(err.message || 'Failed to add driver');
    } finally {
      setAdding(false);
    }
  };

  const updateDriver = async () => {
    if (!editingDriver || !formData.phoneNumber || !formData.fullName || !formData.location) {
      setError('Please fill in all required fields');
      return;
    }

    setAdding(true);
    setError('');

    try {
      const { error: dbError } = await supabase
        .from('drivers')
        .update({
          phone_number: formData.phoneNumber,
          full_name: formData.fullName,
          location: formData.location,
        })
        .eq('id', editingDriver.id);

      if (dbError) throw dbError;

      setShowModal(false);
      setEditingDriver(null);
      setFormData({ phoneNumber: '', fullName: '', location: '', deliveryTypes: [], paymentMethods: [] });
      loadDrivers();
    } catch (err: any) {
      setError(err.message || 'Failed to update driver');
    } finally {
      setAdding(false);
    }
  };

  const openEditModal = (driver: Driver) => {
    setEditingDriver(driver);
    setFormData({
      phoneNumber: driver.phone_number,
      fullName: driver.full_name,
      location: driver.location || '',
      deliveryTypes: Array.isArray(driver.delivery_type) ? driver.delivery_type : [driver.delivery_type].filter(Boolean),
      paymentMethods: driver.payment_methods || [],
    });
    setShowModal(true);
  };

  const confirmDelete = (driver: Driver) => {
    setDriverToDelete(driver);
    setShowDeleteConfirm(true);
  };

  const deleteDriver = async () => {
    if (!driverToDelete) return;

    setDeleting(true);
    setError('');

    try {
      const { error: dbError } = await supabase
        .from('drivers')
        .delete()
        .eq('id', driverToDelete.id);

      if (dbError) throw dbError;

      setShowDeleteConfirm(false);
      setDriverToDelete(null);
      loadDrivers();
    } catch (err: any) {
      setError(err.message || 'Failed to delete driver');
    } finally {
      setDeleting(false);
    }
  };

  const renewKey = async (driverId: string) => {
    try {
      const newKey = generateMonthlyKey();
      const expiresAt = new Date();
      expiresAt.setMonth(expiresAt.getMonth() + 1);

      const { error: dbError } = await supabase
        .from('drivers')
        .update({
          current_key: newKey,
          key_expires_at: expiresAt.toISOString(),
          subscription_status: 'active',
          subscription_start: new Date().toISOString(),
          subscription_expiry: expiresAt.toISOString(),
        })
        .eq('id', driverId);

      if (dbError) throw dbError;
      loadDrivers();
    } catch (err: any) {
      setError(err.message || 'Failed to renew key');
    }
  };

  const approveDriver = async () => {
    if (!driverToApprove) return;

    setApproving(true);
    setError('');

    try {
      const monthlyKey = generateMonthlyKey();
      const expiresAt = new Date();
      expiresAt.setMonth(expiresAt.getMonth() + 1);

      const { data, error: dbError } = await supabase
        .from('drivers')
        .update({
          approval_status: 'approved',
          current_key: monthlyKey,
          key_expires_at: expiresAt.toISOString(),
          approved_at: new Date().toISOString(),
          subscription_status: 'active',
          subscription_start: new Date().toISOString(),
          subscription_expiry: expiresAt.toISOString(),
        })
        .eq('id', driverToApprove.id)
        .eq('approval_status', 'pending')
        .select('id')
        .maybeSingle();

      if (dbError) throw dbError;

      setShowApprovalModal(false);
      setDriverToApprove(null);
      if (!data) {
        setError('This application is no longer pending. Check its latest status.');
      } else {
        setActiveTab('approved');
      }
      loadDrivers();
    } catch (err: any) {
      setError(err.message || 'Failed to approve driver');
    } finally {
      setApproving(false);
    }
  };

  const rejectDriver = async () => {
    if (!driverToApprove || !rejectionReason.trim()) {
      setError('Please provide a reason for rejection');
      return;
    }

    setApproving(true);
    setError('');

    try {
      const { data, error: dbError } = await supabase
        .from('drivers')
        .update({
          approval_status: 'rejected',
          rejection_reason: rejectionReason,
        })
        .eq('id', driverToApprove.id)
        .eq('approval_status', 'pending')
        .select('id')
        .maybeSingle();

      if (dbError) throw dbError;

      setShowApprovalModal(false);
      setDriverToApprove(null);
      if (!data) {
        setError('This application is no longer pending. Check its latest status.');
      }
      setRejectionReason('');
      loadDrivers();
    } catch (err: any) {
      setError(err.message || 'Failed to reject driver');
    } finally {
      setApproving(false);
    }
  };

  const openApprovalMessage = async (driver: Driver, whatsapp: string) => {
    if (!driver.current_key || !driver.key_expires_at || new Date(driver.key_expires_at) <= new Date()) {
      setError('Renew the driver’s monthly key before sharing it.');
      return;
    }

    const message = [
      `Hi ${driver.full_name}, your UniLink driver application has been approved.`,
      `Monthly key: ${driver.current_key}`,
      `Key expiry: ${formatDriverRegistrationDate(driver.key_expires_at)}`,
      `Sign in at https://www.unilinkbase.com/driver/login using your registered phone number (${driver.phone_number}) and this key. Please keep your key private.`,
    ].join('\n\n');

    try {
      setError('');
      await Linking.openURL(`https://wa.me/${whatsapp.slice(1)}?text=${encodeURIComponent(message)}`);
    } catch {
      setError('Could not open WhatsApp. Please try again.');
    }
  };

  const suspendDriver = async (driverId: string) => {
    const { error } = await supabase.from('drivers').update({ suspended: true, suspended_at: new Date().toISOString() }).eq('id', driverId);
    if (error) { setError(error.message); return; }
    loadDrivers();
  };

  const unsuspendDriver = async (driverId: string) => {
    const { error } = await supabase.from('drivers').update({ suspended: false, suspended_at: null }).eq('id', driverId);
    if (error) { setError(error.message); return; }
    loadDrivers();
  };

  const filteredDrivers = activeTab === 'eligibility'
    ? drivers.filter(driver => driver.approval_status === 'approved')
    : drivers.filter(driver => driver.approval_status === activeTab);

  const pendingCount = drivers.filter(d => d.approval_status === 'pending').length;
  const approvedCount = drivers.filter(d => d.approval_status === 'approved').length;
  const rejectedCount = drivers.filter(d => d.approval_status === 'rejected').length;

  const tabColor = activeTab === 'approved' ? A.green : activeTab === 'pending' ? A.amber : activeTab === 'eligibility' ? A.cyan : A.red;

  const getCardBorderColor = (status: string) => {
    if (status === 'approved') return A.green;
    if (status === 'pending') return A.amber;
    return A.red;
  };

  const approvedDriversList = drivers.filter(d => d.approval_status === 'approved');

  const getSubStatus = (driver: Driver): 'active' | 'expired' | 'suspended' | 'none' => {
    if (driver.suspended) return 'suspended';
    if (driver.subscription_status === 'active') return 'active';
    if (driver.subscription_status === 'expired') return 'expired';
    if (driver.subscription_expiry && new Date(driver.subscription_expiry) < new Date()) return 'expired';
    return 'none';
  };

  const getDaysRemaining = (driver: Driver): number | null => {
    if (!driver.subscription_expiry) return null;
    const diff = new Date(driver.subscription_expiry).getTime() - Date.now();
    return Math.ceil(diff / (1000 * 60 * 60 * 24));
  };

  const eligibleCount = approvedDriversList.filter(d => eligibilityMap[d.id] === true).length;
  const activeSubCount = approvedDriversList.filter(d => getSubStatus(d) === 'active').length;
  const expiredSubCount = approvedDriversList.filter(d => getSubStatus(d) === 'expired').length;
  const suspendedCount = approvedDriversList.filter(d => getSubStatus(d) === 'suspended').length;

  if (loading) {
    return <PageSkeleton page="admin/drivers" onBack={() => router.back()}/>;
  }

  return (
    <View style={{ flex: 1, backgroundColor: A.bg }}>
      {/* Header */}
      <View
        style={{
          backgroundColor: A.surface,
          paddingTop: 60,
          paddingBottom: 16,
          paddingHorizontal: 20,
          borderBottomWidth: 1,
          borderBottomColor: A.border,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
        }}
      >
        <TouchableOpacity
          onPress={() => router.back()}
          style={{
            width: 36,
            height: 36,
            borderRadius: 8,
            backgroundColor: A.cyanDim,
            borderWidth: 1,
            borderColor: A.cyan,
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          <ArrowLeft size={18} color={A.cyan} />
        </TouchableOpacity>
        <View style={{ flex: 1 }}>
          <Text style={{ fontSize: 10, fontWeight: '700', letterSpacing: 2, color: A.textMuted, textTransform: 'uppercase' }}>
            FLEET MANAGEMENT
          </Text>
          <Text style={{ fontSize: 22, fontWeight: '800', color: A.text }}>Manage Drivers</Text>
        </View>
        <ConnectionBadge state={connState} />
        <TouchableOpacity
          onPress={() => {
            setEditingDriver(null);
            setFormData({ phoneNumber: '', fullName: '', location: '', deliveryTypes: [], paymentMethods: [] });
            setShowModal(true);
          }}
          style={{
            width: 36,
            height: 36,
            borderRadius: 8,
            backgroundColor: A.greenDim,
            borderWidth: 1,
            borderColor: A.green,
            justifyContent: 'center',
            alignItems: 'center',
          }}
        >
          <Plus size={18} color={A.green} />
        </TouchableOpacity>
      </View>

      {/* Error */}
      {error ? (
        <View style={{ marginHorizontal: 20, marginTop: 12, padding: 12, backgroundColor: A.redDim, borderRadius: 8, borderWidth: 1, borderColor: A.red }}>
          <Text style={{ color: A.red, fontSize: 13 }}>{error}</Text>
        </View>
      ) : null}

      {/* Tabs */}
      <View style={{ flexDirection: 'row', backgroundColor: A.surface, borderBottomWidth: 1, borderBottomColor: A.border }}>
        {([
          { key: 'pending', label: 'Pending', count: pendingCount, color: A.amber },
          { key: 'approved', label: 'Approved', count: approvedCount, color: A.green },
          { key: 'rejected', label: 'Rejected', count: rejectedCount, color: A.red },
          { key: 'eligibility', label: 'Eligibility', count: approvedCount, color: A.cyan },
        ] as const).map(tab => (
          <TouchableOpacity
            key={tab.key}
            style={{
              flex: 1,
              paddingVertical: 14,
              alignItems: 'center',
              borderBottomWidth: 2,
              borderBottomColor: activeTab === tab.key ? tab.color : 'transparent',
            }}
            onPress={() => setActiveTab(tab.key)}
          >
            <Text style={{ fontSize: 13, fontWeight: '600', color: activeTab === tab.key ? tab.color : A.textSub }}>
              {tab.label}{' '}
              <Text style={{ fontSize: 11, color: activeTab === tab.key ? tab.color : A.textMuted }}>
                ({tab.count})
              </Text>
            </Text>
          </TouchableOpacity>
        ))}
      </View>

      {/* University Filter */}
      <View style={{ padding: 16, paddingBottom: 8, backgroundColor: A.surface, borderBottomWidth: 1, borderBottomColor: A.border }}>
        <Text style={{ fontSize: 10, fontWeight: '700', letterSpacing: 2, color: A.textMuted, marginBottom: 8 }}>
          FILTER BY UNIVERSITY
        </Text>
        {Platform.OS === 'web' ? (
          <select
            value={selectedUniversityFilter}
            onChange={(e: any) => setSelectedUniversityFilter(e.target.value)}
            style={{
              backgroundColor: A.inputBg,
              color: A.text,
              border: `1px solid ${A.inputBorder}`,
              borderRadius: 10,
              padding: '12px 16px',
              outlineStyle: 'none',
              width: '100%',
              fontFamily: 'system-ui',
            } as any}
          >
            <option value="">All Universities</option>
            {universities.map((uni) => (
              <option key={uni.id} value={uni.id}>{uni.name}</option>
            ))}
          </select>
        ) : (
          <View style={{ backgroundColor: A.inputBg, borderRadius: 10, borderWidth: 1, borderColor: A.inputBorder, padding: 12 }}>
            <Text style={{ color: A.textSub, fontSize: 14 }}>
              {selectedUniversityFilter
                ? universities.find(u => u.id === selectedUniversityFilter)?.name || 'Selected'
                : 'All Universities'}
            </Text>
          </View>
        )}
      </View>

      <ScrollView style={{ flex: 1 }}>
        {activeTab === 'eligibility' ? (
          <View style={{ padding: 16, gap: 12 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              <View style={{ flex: 1, minWidth: 140, backgroundColor: A.card, borderRadius: 12, borderWidth: 1, borderColor: A.border, padding: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <ShieldCheck size={16} color={A.green} />
                  <Text style={{ fontSize: 10, fontWeight: '700', letterSpacing: 1, color: A.textMuted }}>TOTAL ELIGIBLE</Text>
                </View>
                <Text style={{ fontSize: 24, fontWeight: '800', color: A.green }}>{eligibleCount}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 140, backgroundColor: A.card, borderRadius: 12, borderWidth: 1, borderColor: A.border, padding: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <Calendar size={16} color={A.green} />
                  <Text style={{ fontSize: 10, fontWeight: '700', letterSpacing: 1, color: A.textMuted }}>ACTIVE SUBS</Text>
                </View>
                <Text style={{ fontSize: 24, fontWeight: '800', color: A.green }}>{activeSubCount}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 140, backgroundColor: A.card, borderRadius: 12, borderWidth: 1, borderColor: A.border, padding: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <Clock size={16} color={A.amber} />
                  <Text style={{ fontSize: 10, fontWeight: '700', letterSpacing: 1, color: A.textMuted }}>EXPIRED SUBS</Text>
                </View>
                <Text style={{ fontSize: 24, fontWeight: '800', color: A.amber }}>{expiredSubCount}</Text>
              </View>
              <View style={{ flex: 1, minWidth: 140, backgroundColor: A.card, borderRadius: 12, borderWidth: 1, borderColor: A.border, padding: 12 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 }}>
                  <Ban size={16} color={A.red} />
                  <Text style={{ fontSize: 10, fontWeight: '700', letterSpacing: 1, color: A.textMuted }}>SUSPENDED</Text>
                </View>
                <Text style={{ fontSize: 24, fontWeight: '800', color: A.red }}>{suspendedCount}</Text>
              </View>
            </View>

            <View style={{ paddingHorizontal: 4, paddingTop: 4, paddingBottom: 4 }}>
              <Text style={{ fontSize: 10, fontWeight: '700', letterSpacing: 2, color: A.textMuted }}>
                SUBSCRIPTION STATUS — {approvedDriversList.length}
              </Text>
            </View>

            {approvedDriversList.length === 0 ? (
              <View style={{ padding: 40, alignItems: 'center' }}>
                <ShieldAlert size={40} color={A.textMuted} />
                <Text style={{ fontSize: 15, color: A.textSub, marginTop: 12 }}>No approved drivers</Text>
              </View>
            ) : (
              <Animated.View style={{ gap: 12, opacity: fadeAnim, transform: [{ translateY: slideAnim }] }}>
                {approvedDriversList.map(driver => {
                  const subStatus = getSubStatus(driver);
                  const daysRemaining = getDaysRemaining(driver);
                  const isEligible = eligibilityMap[driver.id] === true;
                  const subColor = subStatus === 'active' ? A.green : subStatus === 'expired' ? A.amber : subStatus === 'suspended' ? A.red : A.cyan;
                  const subLabel = subStatus === 'active' ? 'Active' : subStatus === 'expired' ? 'Expired' : subStatus === 'suspended' ? 'Suspended' : 'No Subscription';
                  return (
                    <View key={driver.id} style={{ backgroundColor: A.card, borderRadius: 14, borderWidth: 1, borderColor: A.border, overflow: 'hidden' }}>
                      <View style={{ flexDirection: 'row' }}>
                        <View style={{ width: 3, backgroundColor: subColor, alignSelf: 'stretch' }} />
                        <View style={{ flex: 1, padding: 14 }}>
                          <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                            <View style={{ width: 44, height: 44, borderRadius: 10, backgroundColor: subStatus === 'active' ? A.greenDim : subStatus === 'expired' ? A.amberDim : subStatus === 'suspended' ? A.redDim : A.cyanDim, justifyContent: 'center', alignItems: 'center' }}>
                              <Truck size={22} color={subColor} />
                            </View>
                            <View style={{ flex: 1 }}>
                              <Text style={{ fontSize: 17, fontWeight: '700', color: A.text }}>{driver.full_name}</Text>
                              <Text style={{ fontSize: 13, color: A.textSub, marginTop: 2 }}>{driver.phone_number}</Text>
                              {driver.universities ? (
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
                                  <School size={12} color={A.cyan} />
                                  <Text style={{ fontSize: 12, color: A.cyan, fontWeight: '500' }}>{driver.universities.name}</Text>
                                </View>
                              ) : null}
                            </View>
                            <View style={{ alignItems: 'flex-end', gap: 6 }}>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: subStatus === 'active' ? A.greenDim : subStatus === 'expired' ? A.amberDim : subStatus === 'suspended' ? A.redDim : A.cyanDim, borderWidth: 1, borderColor: subStatus === 'none' ? A.border : subColor, borderRadius: 8, paddingVertical: 4, paddingHorizontal: 8 }}>
                                {subStatus === 'active' ? <ShieldCheck size={12} color={A.green} /> : subStatus === 'suspended' ? <Ban size={12} color={A.red} /> : <ShieldAlert size={12} color={subStatus === 'none' ? A.textMuted : A.amber} />}
                                <Text style={{ fontSize: 11, fontWeight: '700', color: subStatus === 'none' ? A.textSub : subColor }}>{subLabel}</Text>
                              </View>
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: isEligible ? A.greenDim : A.redDim, borderWidth: 1, borderColor: isEligible ? A.green : A.red, borderRadius: 8, paddingVertical: 3, paddingHorizontal: 8 }}>
                                {isEligible ? <ShieldCheck size={11} color={A.green} /> : <ShieldAlert size={11} color={A.red} />}
                                <Text style={{ fontSize: 10, fontWeight: '700', color: isEligible ? A.green : A.red }}>{isEligible ? 'Eligible' : 'Ineligible'}</Text>
                              </View>
                            </View>
                          </View>

                          <View style={{ marginTop: 10, gap: 4 }}>
                            {driver.subscription_expiry ? (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Calendar size={12} color={A.textSub} />
                                <Text style={{ fontSize: 12, color: A.textSub }}>Expires: {new Date(driver.subscription_expiry).toLocaleDateString()}</Text>
                              </View>
                            ) : null}
                            {subStatus === 'active' && daysRemaining !== null ? (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Clock size={12} color={daysRemaining > 7 ? A.green : A.amber} />
                                <Text style={{ fontSize: 12, color: daysRemaining > 7 ? A.green : A.amber, fontWeight: '600' }}>{daysRemaining} day{daysRemaining === 1 ? '' : 's'} remaining</Text>
                              </View>
                            ) : null}
                            {driver.suspended && driver.suspended_at ? (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <Ban size={12} color={A.red} />
                                <Text style={{ fontSize: 12, color: A.red }}>Suspended: {new Date(driver.suspended_at).toLocaleDateString()}</Text>
                              </View>
                            ) : null}
                          </View>

                          <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
                            {subStatus === 'suspended' ? (
                              <TouchableOpacity style={{ flex: 1, backgroundColor: A.greenDim, borderWidth: 1, borderColor: A.green, padding: 10, borderRadius: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }} onPress={() => unsuspendDriver(driver.id)}>
                                <ShieldCheck size={16} color={A.green} />
                                <Text style={{ color: A.green, fontSize: 13, fontWeight: '700' }}>Unsuspend</Text>
                              </TouchableOpacity>
                            ) : subStatus === 'expired' ? (
                              <TouchableOpacity style={{ flex: 1, backgroundColor: A.amberDim, borderWidth: 1, borderColor: A.amber, padding: 10, borderRadius: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }} onPress={() => renewKey(driver.id)}>
                                <RefreshCw size={16} color={A.amber} />
                                <Text style={{ color: A.amber, fontSize: 13, fontWeight: '700' }}>Renew Subscription</Text>
                              </TouchableOpacity>
                            ) : subStatus === 'active' ? (
                              <TouchableOpacity style={{ flex: 1, backgroundColor: A.redDim, borderWidth: 1, borderColor: A.red, padding: 10, borderRadius: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }} onPress={() => suspendDriver(driver.id)}>
                                <Ban size={16} color={A.red} />
                                <Text style={{ color: A.red, fontSize: 13, fontWeight: '700' }}>Suspend</Text>
                              </TouchableOpacity>
                            ) : (
                              <TouchableOpacity style={{ flex: 1, backgroundColor: A.cyanDim, borderWidth: 1, borderColor: A.cyan, padding: 10, borderRadius: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }} onPress={() => renewKey(driver.id)}>
                                <RefreshCw size={16} color={A.cyan} />
                                <Text style={{ color: A.cyan, fontSize: 13, fontWeight: '700' }}>Activate Subscription</Text>
                              </TouchableOpacity>
                            )}
                          </View>
                        </View>
                      </View>
                    </View>
                  );
                })}
              </Animated.View>
            )}
          </View>
        ) : (
        <>
        {/* Section title */}
        <View style={{ paddingHorizontal: 20, paddingTop: 16, paddingBottom: 8 }}>
          <Text style={{ fontSize: 10, fontWeight: '700', letterSpacing: 2, color: A.textMuted }}>
            {activeTab === 'pending' ? 'PENDING APPLICATIONS' : activeTab === 'approved' ? 'APPROVED DRIVERS' : 'REJECTED APPLICATIONS'} — {filteredDrivers.length}
          </Text>
        </View>

        {filteredDrivers.length === 0 ? (
          <View style={{ padding: 40, alignItems: 'center' }}>
            <Truck size={40} color={A.textMuted} />
            <Text style={{ fontSize: 15, color: A.textSub, marginTop: 12 }}>
              {activeTab === 'pending' ? 'No pending applications' : activeTab === 'approved' ? 'No approved drivers' : 'No rejected applications'}
            </Text>
          </View>
        ) : (
          <Animated.View
            style={{
              padding: 16,
              paddingTop: 0,
              gap: 12,
              opacity: fadeAnim,
              transform: [{ translateY: slideAnim }],
            }}
          >
            {filteredDrivers.map(driver => {
              const isExpired = driver.key_expires_at && new Date(driver.key_expires_at) < new Date();
              const isPending = driver.approval_status === 'pending';
              const whatsapp = normalizeWhatsAppNumber(driverContacts[driver.id] ?? '');
              const canShareKey = driver.approval_status === 'approved' && !driver.suspended
                && Boolean(driver.current_key && driver.key_expires_at) && !isExpired;
              const accentColor = getCardBorderColor(driver.approval_status);
              const subStatus = getSubStatus(driver);
              const daysRemaining = getDaysRemaining(driver);
              const subColor = subStatus === 'active' ? A.green : subStatus === 'expired' ? A.amber : subStatus === 'suspended' ? A.red : A.cyan;

              return (
                <View
                  key={driver.id}
                  style={{
                    backgroundColor: A.card,
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: A.border,
                    overflow: 'hidden',
                  }}
                >
                  {/* Left accent bar */}
                  <View style={{ flexDirection: 'row' }}>
                    <View style={{ width: 3, backgroundColor: accentColor, alignSelf: 'stretch' }} />
                    <View style={{ flex: 1, padding: 14 }}>
                      {/* Driver header row */}
                      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
                        <View
                          style={{
                            width: 44,
                            height: 44,
                            borderRadius: 10,
                            backgroundColor: accentColor === A.green ? A.greenDim : accentColor === A.amber ? A.amberDim : A.redDim,
                            justifyContent: 'center',
                            alignItems: 'center',
                          }}
                        >
                          <Truck size={22} color={accentColor} />
                        </View>

                        <View style={{ flex: 1 }}>
                          <Text style={{ fontSize: 17, fontWeight: '700', color: A.text }}>{driver.full_name}</Text>
                          <Text style={{ fontSize: 13, color: A.textSub, marginTop: 2 }}>{driver.phone_number}</Text>
                          {driver.universities && (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 4 }}>
                              <School size={12} color={A.cyan} />
                              <Text style={{ fontSize: 12, color: A.cyan, fontWeight: '500' }}>{driver.universities.name}</Text>
                            </View>
                          )}
                        </View>

                        {/* Actions */}
                        <View style={{ flexDirection: 'row', gap: 8 }}>
                          <TouchableOpacity
                            onPress={() => openEditModal(driver)}
                            style={{ width: 32, height: 32, borderRadius: 8, backgroundColor: A.blueDim, borderWidth: 1, borderColor: A.blue, justifyContent: 'center', alignItems: 'center' }}
                          >
                            <Edit2 size={15} color={A.blue} />
                          </TouchableOpacity>
                          <TouchableOpacity
                            onPress={() => confirmDelete(driver)}
                            style={{ width: 32, height: 32, borderRadius: 8, backgroundColor: A.redDim, borderWidth: 1, borderColor: A.red, justifyContent: 'center', alignItems: 'center' }}
                          >
                            <Trash2 size={15} color={A.red} />
                          </TouchableOpacity>
                        </View>
                      </View>

                      {/* Details */}
                      <View style={{ marginTop: 10, gap: 4 }}>
                        <Text style={{ fontSize: 12, color: A.textSub }}>
                          Registered {formatDriverRegistrationDate(driver.created_at)}
                        </Text>
                        {contactAccess === 'granted' && (
                          <Text style={{ fontSize: 12, color: A.textSub }}>WhatsApp: {whatsapp ?? 'Not provided during registration'}</Text>
                        )}
                        {contactAccess === 'sign-in' && (
                          <TouchableOpacity accessibilityRole="button" onPress={() => router.replace('/admin/login')}>
                            <Text style={{ fontSize: 12, color: A.cyan }}>Sign in again to view WhatsApp</Text>
                          </TouchableOpacity>
                        )}
                        {contactAccess === 'error' && (
                          <TouchableOpacity accessibilityRole="button" onPress={loadDrivers}>
                            <Text style={{ fontSize: 12, color: A.red }}>Could not load WhatsApp. Retry</Text>
                          </TouchableOpacity>
                        )}
                        {driver.email && (
                          <Text style={{ fontSize: 12, color: A.textSub }}>Email: {driver.email}</Text>
                        )}
                        {driver.address && (
                          <Text style={{ fontSize: 12, color: A.textSub }}>Address: {driver.address}</Text>
                        )}
                        {driver.national_id && (
                          <Text style={{ fontSize: 12, color: A.textSub }}>ID: {driver.national_id}</Text>
                        )}
                        {driver.national_id_photo_url && (
                          <TouchableOpacity
                            style={{ marginTop: 6, backgroundColor: A.cyanDim, borderWidth: 1, borderColor: A.cyan, borderRadius: 8, paddingVertical: 8, paddingHorizontal: 12, flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'flex-start' }}
                            onPress={() => {
                              setIdPhotoUrl(driver.national_id_photo_url!);
                              setShowIdPhotoModal(true);
                            }}
                          >
                            <CreditCard size={14} color={A.cyan} />
                            <Text style={{ color: A.cyan, fontSize: 12, fontWeight: '600' }}>View ID Card Photo</Text>
                          </TouchableOpacity>
                        )}
                        <Text style={{ fontSize: 12, color: A.textSub }}>
                          Delivery: {typeof driver.delivery_type === 'string' ? driver.delivery_type : (driver.delivery_type || []).join(', ')}
                        </Text>
                        {driver.vehicle_type && (
                          <Text style={{ fontSize: 12, color: A.textSub }}>Vehicle: {driver.vehicle_type}</Text>
                        )}
                        {driver.vehicle_registration && (
                          <Text style={{ fontSize: 12, color: A.textSub }}>Reg: {driver.vehicle_registration}</Text>
                        )}

                        {/* Key info for approved drivers */}
                        {!isPending && driver.current_key && (
                          <View style={{ marginTop: 6, backgroundColor: A.surface, borderRadius: 8, padding: 10, borderWidth: 1, borderColor: A.border }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                              <Key size={12} color={A.amber} />
                              <Text style={{ fontSize: 10, fontWeight: '700', letterSpacing: 1, color: A.amber }}>ACCESS KEY</Text>
                            </View>
                            <Text style={{ fontSize: 14, fontWeight: '700', color: isExpired ? A.red : A.text, fontFamily: 'monospace' }}>
                              {driver.current_key}
                              {isExpired && <Text style={{ color: A.red, fontWeight: '700' }}> (EXPIRED)</Text>}
                            </Text>
                            {driver.key_expires_at && (
                              <Text style={{ fontSize: 11, color: A.textSub, marginTop: 2 }}>
                                Expires: {new Date(driver.key_expires_at).toLocaleDateString()}
                              </Text>
                            )}
                          </View>
                        )}

                        {driver.approval_status === 'approved' && (
                          <View style={{ marginTop: 6, flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, backgroundColor: subStatus === 'active' ? A.greenDim : subStatus === 'expired' ? A.amberDim : subStatus === 'suspended' ? A.redDim : A.cyanDim, borderWidth: 1, borderColor: subStatus === 'none' ? A.border : subColor, borderRadius: 8, paddingVertical: 3, paddingHorizontal: 8 }}>
                              {subStatus === 'active' ? <ShieldCheck size={11} color={A.green} /> : subStatus === 'suspended' ? <Ban size={11} color={A.red} /> : <ShieldAlert size={11} color={subStatus === 'none' ? A.textMuted : A.amber} />}
                              <Text style={{ fontSize: 11, fontWeight: '700', color: subStatus === 'none' ? A.textSub : subColor }}>{subStatus === 'active' ? 'Active' : subStatus === 'expired' ? 'Expired' : subStatus === 'suspended' ? 'Suspended' : 'No Subscription'}</Text>
                            </View>
                            {subStatus === 'active' && daysRemaining !== null ? (
                              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                <Clock size={11} color={daysRemaining > 7 ? A.green : A.amber} />
                                <Text style={{ fontSize: 11, color: daysRemaining > 7 ? A.green : A.amber, fontWeight: '600' }}>{daysRemaining}d left</Text>
                              </View>
                            ) : null}
                          </View>
                        )}

                        {/* Rejection reason */}
                        {driver.approval_status === 'rejected' && driver.rejection_reason && (
                          <View style={{ marginTop: 6, backgroundColor: A.redDim, borderRadius: 8, padding: 10, borderWidth: 1, borderColor: A.red }}>
                            <Text style={{ fontSize: 12, color: A.red, fontWeight: '600' }}>
                              Reason: {driver.rejection_reason}
                            </Text>
                          </View>
                        )}
                      </View>

                      {canShareKey && whatsapp && (
                        <TouchableOpacity
                          accessibilityRole="button"
                          style={{ marginTop: 10, backgroundColor: A.greenDim, borderWidth: 1, borderColor: A.green, padding: 10, borderRadius: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                          onPress={() => void openApprovalMessage(driver, whatsapp)}
                        >
                          <MessageCircle size={16} color={A.green} />
                          <Text style={{ color: A.green, fontSize: 13, fontWeight: '700' }}>Share approval &amp; key via WhatsApp</Text>
                        </TouchableOpacity>
                      )}

                      {/* Pending approval actions */}
                      {isPending && (
                        <View style={{ flexDirection: 'row', gap: 8, marginTop: 12 }}>
                          <TouchableOpacity
                            style={{ flex: 1, backgroundColor: A.greenDim, borderWidth: 1, borderColor: A.green, padding: 10, borderRadius: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                            onPress={() => {
                              setDriverToApprove(driver);
                              setShowApprovalModal(true);
                              setRejectionReason('');
                            }}
                          >
                            <CheckCircle size={16} color={A.green} />
                            <Text style={{ color: A.green, fontSize: 13, fontWeight: '700' }}>Approve</Text>
                          </TouchableOpacity>
                          <TouchableOpacity
                            style={{ flex: 1, backgroundColor: A.redDim, borderWidth: 1, borderColor: A.red, padding: 10, borderRadius: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                            onPress={() => {
                              setDriverToApprove(driver);
                              setShowApprovalModal(true);
                              setRejectionReason('');
                            }}
                          >
                            <XCircle size={16} color={A.red} />
                            <Text style={{ color: A.red, fontSize: 13, fontWeight: '700' }}>Reject</Text>
                          </TouchableOpacity>
                        </View>
                      )}

                      {/* Renew key for expired approved drivers */}
                      {!isPending && isExpired && (
                        <TouchableOpacity
                          style={{ marginTop: 10, backgroundColor: A.amberDim, borderWidth: 1, borderColor: A.amber, padding: 10, borderRadius: 8, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 6 }}
                          onPress={() => renewKey(driver.id)}
                        >
                          <RefreshCw size={16} color={A.amber} />
                          <Text style={{ color: A.amber, fontSize: 13, fontWeight: '700' }}>Renew Key</Text>
                        </TouchableOpacity>
                      )}
                    </View>
                  </View>
                </View>
              );
            })}
          </Animated.View>
        )}
        </>
        )}
      </ScrollView>

      {/* Add/Edit Driver Modal */}
      <Modal visible={showModal} animationType="slide" transparent>
        <View style={{ flex: 1, backgroundColor: A.overlay, justifyContent: 'flex-end' }}>
          <View
            style={{
              backgroundColor: A.surface,
              borderTopLeftRadius: 20,
              borderTopRightRadius: 20,
              borderTopWidth: 1,
              borderColor: A.border,
              padding: 20,
              paddingBottom: 40,
            }}
          >
            <Text style={{ fontSize: 22, fontWeight: '800', color: A.text, marginBottom: 4 }}>
              {editingDriver ? 'Edit Driver' : 'Add New Driver'}
            </Text>
            <Text style={{ fontSize: 10, fontWeight: '700', letterSpacing: 2, color: A.textMuted, marginBottom: 20 }}>
              {editingDriver ? 'UPDATE DRIVER DETAILS' : 'REGISTER NEW DRIVER'}
            </Text>

            <View style={{ gap: 14, marginBottom: 20 }}>
              <View style={{ gap: 6 }}>
                <Text style={{ fontSize: 11, fontWeight: '700', letterSpacing: 1, color: A.textMuted }}>FULL NAME</Text>
                <TextInput
                  style={{ backgroundColor: A.inputBg, borderWidth: 1, borderColor: A.inputBorder, borderRadius: 10, padding: 12, fontSize: 15, color: A.text }}
                  value={formData.fullName}
                  onChangeText={text => setFormData({ ...formData, fullName: text })}
                  placeholder="Enter full name"
                  placeholderTextColor={A.textMuted}
                />
              </View>

              <View style={{ gap: 6 }}>
                <Text style={{ fontSize: 11, fontWeight: '700', letterSpacing: 1, color: A.textMuted }}>PHONE NUMBER</Text>
                <TextInput
                  style={{ backgroundColor: A.inputBg, borderWidth: 1, borderColor: A.inputBorder, borderRadius: 10, padding: 12, fontSize: 15, color: A.text }}
                  value={formData.phoneNumber}
                  onChangeText={text => setFormData({ ...formData, phoneNumber: text })}
                  placeholder="Enter phone number"
                  placeholderTextColor={A.textMuted}
                  keyboardType="phone-pad"
                />
              </View>

              <View style={{ gap: 6 }}>
                <Text style={{ fontSize: 11, fontWeight: '700', letterSpacing: 1, color: A.textMuted }}>LOCATION</Text>
                <TextInput
                  style={{ backgroundColor: A.inputBg, borderWidth: 1, borderColor: A.inputBorder, borderRadius: 10, padding: 12, fontSize: 15, color: A.text }}
                  value={formData.location}
                  onChangeText={text => setFormData({ ...formData, location: text })}
                  placeholder="e.g., Harare CBD, Avondale, Borrowdale"
                  placeholderTextColor={A.textMuted}
                />
                <Text style={{ fontSize: 11, color: A.textSub, fontStyle: 'italic' }}>
                  Enter the area where the driver operates
                </Text>
              </View>

              <Text style={{ fontSize: 11, color: A.textSub, fontStyle: 'italic' }}>
                Note: Delivery types, payment methods, and availability are controlled by the driver through their settings page.
              </Text>

              {!editingDriver && (
                <Text style={{ fontSize: 11, color: A.cyan, fontStyle: 'italic' }}>
                  A monthly key will be automatically generated for the driver.
                </Text>
              )}
              {editingDriver && (
                <Text style={{ fontSize: 11, color: A.cyan, fontStyle: 'italic' }}>
                  To update the driver's authentication key, use the "Renew Key" button.
                </Text>
              )}
            </View>

            <View style={{ flexDirection: 'row', gap: 12 }}>
              <TouchableOpacity
                style={{ flex: 1, padding: 14, borderRadius: 10, borderWidth: 1, borderColor: A.border, alignItems: 'center' }}
                onPress={() => {
                  setShowModal(false);
                  setEditingDriver(null);
                  setFormData({ phoneNumber: '', fullName: '', location: '', deliveryTypes: [], paymentMethods: [] });
                  setError('');
                }}
              >
                <Text style={{ fontSize: 15, fontWeight: '600', color: A.textSub }}>Cancel</Text>
              </TouchableOpacity>

              <TouchableOpacity
                style={{ flex: 1, backgroundColor: A.cyan, padding: 14, borderRadius: 10, alignItems: 'center', opacity: adding ? 0.6 : 1 }}
                onPress={editingDriver ? updateDriver : addDriver}
                disabled={adding}
              >
                <Text style={{ fontSize: 15, fontWeight: '700', color: A.bg }}>
                  {adding
                    ? editingDriver ? 'Updating...' : 'Adding...'
                    : editingDriver ? 'Update Driver' : 'Add Driver'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Delete Confirm Modal */}
      <Modal visible={showDeleteConfirm} animationType="fade" transparent>
        <View style={{ flex: 1, backgroundColor: A.overlay, justifyContent: 'center', alignItems: 'center', padding: 20 }}>
          <View style={{ backgroundColor: A.surface, borderRadius: 16, padding: 24, width: '100%', maxWidth: 400, borderWidth: 1, borderColor: A.border }}>
            <View style={{ width: 44, height: 44, borderRadius: 10, backgroundColor: A.redDim, borderWidth: 1, borderColor: A.red, justifyContent: 'center', alignItems: 'center', marginBottom: 16 }}>
              <Trash2 size={22} color={A.red} />
            </View>
            <Text style={{ fontSize: 20, fontWeight: '800', color: A.text, marginBottom: 8 }}>Delete Driver?</Text>
            <Text style={{ fontSize: 14, color: A.textSub, marginBottom: 24, lineHeight: 22 }}>
              Are you sure you want to delete {driverToDelete?.full_name}? This action cannot be undone.
            </Text>
            <View style={{ flexDirection: 'row', gap: 12 }}>
              <TouchableOpacity
                style={{ flex: 1, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: A.border, alignItems: 'center' }}
                onPress={() => { setShowDeleteConfirm(false); setDriverToDelete(null); }}
                disabled={deleting}
              >
                <Text style={{ fontSize: 15, fontWeight: '600', color: A.textSub }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={{ flex: 1, backgroundColor: A.red, padding: 12, borderRadius: 10, alignItems: 'center', opacity: deleting ? 0.6 : 1 }}
                onPress={deleteDriver}
                disabled={deleting}
              >
                <Text style={{ fontSize: 15, fontWeight: '700', color: '#fff' }}>
                  {deleting ? 'Deleting...' : 'Delete'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Approval/Rejection Modal */}
      <Modal visible={showApprovalModal} animationType="fade" transparent>
        <View style={{ flex: 1, backgroundColor: A.overlay, justifyContent: 'center', alignItems: 'center', padding: 20 }}>
          <View style={{ backgroundColor: A.surface, borderRadius: 16, padding: 24, width: '100%', maxWidth: 440, borderWidth: 1, borderColor: A.border }}>
            <Text style={{ fontSize: 10, fontWeight: '700', letterSpacing: 2, color: A.textMuted, marginBottom: 6 }}>DRIVER REVIEW</Text>
            <Text style={{ fontSize: 20, fontWeight: '800', color: A.text, marginBottom: 8 }}>
              {driverToApprove ? `Review ${driverToApprove.full_name}` : 'Review Driver'}
            </Text>
            <Text style={{ fontSize: 14, color: A.textSub, marginBottom: 16, lineHeight: 22 }}>
              Would you like to approve or reject this driver registration?
            </Text>

            <View style={{ gap: 6, marginBottom: 20 }}>
              <Text style={{ fontSize: 11, fontWeight: '700', letterSpacing: 1, color: A.textMuted }}>REJECTION REASON (if rejecting)</Text>
              <TextInput
                style={{ backgroundColor: A.inputBg, borderWidth: 1, borderColor: A.inputBorder, borderRadius: 10, padding: 12, fontSize: 14, color: A.text, minHeight: 80, textAlignVertical: 'top' }}
                value={rejectionReason}
                onChangeText={setRejectionReason}
                placeholder="Enter reason for rejection..."
                placeholderTextColor={A.textMuted}
                multiline
                numberOfLines={3}
              />
            </View>

            <View style={{ flexDirection: 'row', gap: 10 }}>
              <TouchableOpacity
                style={{ flex: 1, padding: 12, borderRadius: 10, borderWidth: 1, borderColor: A.border, alignItems: 'center' }}
                onPress={() => { setShowApprovalModal(false); setDriverToApprove(null); setRejectionReason(''); }}
                disabled={approving}
              >
                <Text style={{ fontSize: 14, fontWeight: '600', color: A.textSub }}>Cancel</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={{ flex: 1, backgroundColor: A.red, padding: 12, borderRadius: 10, alignItems: 'center', opacity: approving ? 0.6 : 1 }}
                onPress={rejectDriver}
                disabled={approving}
              >
                <Text style={{ fontSize: 14, fontWeight: '700', color: '#fff' }}>
                  {approving ? 'Processing...' : 'Reject'}
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={{ flex: 1, backgroundColor: A.green, padding: 12, borderRadius: 10, alignItems: 'center', opacity: approving ? 0.6 : 1 }}
                onPress={approveDriver}
                disabled={approving}
              >
                <Text style={{ fontSize: 14, fontWeight: '700', color: A.bg }}>
                  {approving ? 'Processing...' : 'Approve'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* ID Photo Viewer Modal */}
      <Modal visible={showIdPhotoModal} animationType="fade" transparent>
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.85)', justifyContent: 'center', alignItems: 'center', padding: 20 }}>
          <View style={{ backgroundColor: A.surface, borderRadius: 16, padding: 20, width: '100%', maxWidth: 500, borderWidth: 1, borderColor: A.border }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: 16 }}>
              <Text style={{ fontSize: 16, fontWeight: '700', color: A.text }}>National ID Card</Text>
              <TouchableOpacity
                onPress={() => { setShowIdPhotoModal(false); setIdPhotoUrl(null); }}
                style={{ width: 32, height: 32, borderRadius: 8, backgroundColor: A.surface, borderWidth: 1, borderColor: A.border, justifyContent: 'center', alignItems: 'center' }}
              >
                <Text style={{ color: A.textSub, fontSize: 18 }}>x</Text>
              </TouchableOpacity>
            </View>
            {idPhotoUrl && Platform.OS === 'web' ? (
              <img
                src={idPhotoUrl}
                style={{ width: '100%', maxHeight: 400, borderRadius: 10, objectFit: 'contain' as any }}
                alt="National ID Card"
              />
            ) : (
              <View style={{ height: 300, backgroundColor: A.card, borderRadius: 10, justifyContent: 'center', alignItems: 'center' }}>
                <Text style={{ color: A.textSub }}>Photo not available on this platform</Text>
              </View>
            )}
          </View>
        </View>
      </Modal>
    </View>
  );
}
