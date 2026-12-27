import React, { useEffect, useState } from 'react';
import { View, Text, TouchableOpacity, StyleSheet, ActivityIndicator, Image } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import * as ImageManipulator from 'expo-image-manipulator';
import { Ionicons } from '@expo/vector-icons';
import { extractApiError } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../theme/ThemeContext';
import { AvisoError, BotonPrimario, Campo, Etiqueta, HojaModal, Segmentado } from './ui';

const SEXOS = [
  { key: 'M', label: 'Masculino' },
  { key: 'F', label: 'Femenino' },
  { key: 'otro', label: 'Otro' },
] as const;

interface ProfileEditModalProps {
  visible: boolean;
  onClose: () => void;
}

export const ProfileEditModal: React.FC<ProfileEditModalProps> = ({ visible, onClose }) => {
  const {
    perfil,
    avatarDataUrl,
    actualizarDatosPerfil,
    subirFotoPerfil,
    eliminarFotoPerfil,
  } = useAuth();
  const { colors } = useTheme();

  const [nombre, setNombre] = useState('');
  const [telefono, setTelefono] = useState('');
  const [sexo, setSexo] = useState<'M' | 'F' | 'otro' | null>(null);
  const [fechaNacimiento, setFechaNacimiento] = useState('');
  const [alturaCm, setAlturaCm] = useState('');
  const [acudiente, setAcudiente] = useState('');

  const [savingData, setSavingData] = useState(false);
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [photoBadge, setPhotoBadge] = useState<string | null>(null);

  useEffect(() => {
    if (visible && perfil) {
      setNombre(perfil.nombre || '');
      setTelefono(perfil.telefono || '');
      setSexo((perfil.sexo as 'M' | 'F' | 'otro') || null);
      setFechaNacimiento(perfil.fecha_nacimiento || '');
      setAlturaCm(perfil.altura_cm ? String(perfil.altura_cm) : '');
      setAcudiente(perfil.acudiente_nombre || '');
      setErrorMsg(null);
      setPhotoBadge(null);
    }
  }, [visible, perfil]);

  const formatBirthDate = (text: string) => {
    const digits = text.replace(/\D/g, '').slice(0, 8);
    if (digits.length <= 4) return digits;
    if (digits.length <= 6) return `${digits.slice(0, 4)}-${digits.slice(4)}`;
    return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6)}`;
  };

  const handlePickImage = async (source: 'library' | 'camera') => {
    setErrorMsg(null);
    setPhotoBadge(null);

    try {
      if (source === 'camera') {
        const perm = await ImagePicker.requestCameraPermissionsAsync();
        if (!perm.granted) {
          setErrorMsg('Permite el acceso a la cámara en los ajustes de tu teléfono para tomar tu foto.');
          return;
        }
      } else {
        const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (!perm.granted) {
          setErrorMsg('Permite el acceso a tus fotos para elegir una imagen de perfil.');
          return;
        }
      }

      const pickerFn =
        source === 'camera'
          ? ImagePicker.launchCameraAsync
          : ImagePicker.launchImageLibraryAsync;

      const result = await pickerFn({
        mediaTypes: ['images'],
        allowsEditing: true,
        aspect: [1, 1],
        quality: 0.8,
      });

      const asset = result.assets?.[0];
      if (result.canceled || !asset?.uri) {
        return;
      }

      setUploadingPhoto(true);
      // Redimensionar y convertir a JPEG liviano en el teléfono (resuelve HEIC / 48MP en galería iOS)
      const manipulated = await ImageManipulator.manipulateAsync(
        asset.uri,
        [{ resize: { width: 400 } }],
        {
          compress: 0.7,
          format: ImageManipulator.SaveFormat.JPEG,
          base64: true,
        }
      );

      if (!manipulated.base64) {
        setErrorMsg('No se pudo procesar la imagen seleccionada. Intenta con otra foto.');
        return;
      }

      const saved = await subirFotoPerfil(manipulated.base64);
      const kb = (saved.bytes_size / 1024).toFixed(1);
      setPhotoBadge(`Foto guardada (${kb} KB)`);
    } catch (err: any) {
      setErrorMsg(extractApiError(err, 'No se pudo subir la foto de perfil.'));
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleRemovePhoto = async () => {
    setErrorMsg(null);
    setPhotoBadge(null);
    setUploadingPhoto(true);
    try {
      await eliminarFotoPerfil();
      setPhotoBadge('Foto eliminada');
    } catch (err: any) {
      setErrorMsg(extractApiError(err, 'No se pudo eliminar la foto.'));
    } finally {
      setUploadingPhoto(false);
    }
  };

  const handleSaveProfile = async () => {
    setErrorMsg(null);
    if (nombre.trim().length < 2) {
      setErrorMsg('Ingresa tu nombre completo.');
      return;
    }

    let parsedAltura: number | null = null;
    if (alturaCm.trim()) {
      const val = Number(alturaCm.replace(',', '.'));
      if (Number.isNaN(val) || val < 80 || val > 250) {
        setErrorMsg('La estatura debe estar entre 80 y 250 cm.');
        return;
      }
      parsedAltura = val;
    }

    let fechaFinal: string | null = null;
    if (fechaNacimiento.trim()) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(fechaNacimiento.trim())) {
        setErrorMsg('Usa el formato AAAA-MM-DD en tu fecha de nacimiento.');
        return;
      }
      fechaFinal = fechaNacimiento.trim();
    }

    setSavingData(true);
    try {
      await actualizarDatosPerfil({
        nombre: nombre.trim(),
        telefono: telefono.trim() || null,
        sexo,
        fecha_nacimiento: fechaFinal,
        altura_cm: parsedAltura,
        acudiente_nombre: acudiente.trim() || null,
      });
      onClose();
    } catch (err: any) {
      setErrorMsg(extractApiError(err, 'No se pudieron actualizar tus datos personales.'));
    } finally {
      setSavingData(false);
    }
  };

  const initial = (perfil?.nombre || 'A').charAt(0).toUpperCase();

  const BotonFoto: React.FC<{ icono: keyof typeof Ionicons.glyphMap; texto: string; onPress: () => void }> = ({
    icono,
    texto,
    onPress,
  }) => (
    <TouchableOpacity
      disabled={uploadingPhoto}
      onPress={onPress}
      style={[styles.fotoBtn, { borderColor: colors.border, backgroundColor: colors.surface }]}
    >
      <Ionicons name={icono} size={15} color={colors.textSecondary} />
      <Text style={[styles.fotoBtnTexto, { color: colors.text }]}>{texto}</Text>
    </TouchableOpacity>
  );

  return (
    <HojaModal
      visible={visible}
      titulo="Editar perfil"
      onCerrar={onClose}
      pie={<BotonPrimario texto="Guardar cambios" onPress={handleSaveProfile} cargando={savingData} />}
    >
      {/* Foto de perfil */}
      <View style={styles.fotoFila}>
        <View style={styles.avatarContainer}>
          {avatarDataUrl ? (
            <Image source={{ uri: avatarDataUrl }} style={styles.avatarImg} />
          ) : (
            <View style={[styles.avatarImg, styles.avatarFallback, { backgroundColor: colors.surfaceSubtle }]}>
              <Text style={[styles.avatarInitial, { color: colors.textSecondary }]}>{initial}</Text>
            </View>
          )}
          {uploadingPhoto && (
            <View style={styles.avatarLoadingOverlay}>
              <ActivityIndicator color="#FFFFFF" />
            </View>
          )}
        </View>

        <View style={{ flex: 1, gap: 8 }}>
          <View style={styles.fotoAcciones}>
            <BotonFoto icono="images-outline" texto="Galería" onPress={() => handlePickImage('library')} />
            <BotonFoto icono="camera-outline" texto="Cámara" onPress={() => handlePickImage('camera')} />
          </View>
          {avatarDataUrl && !uploadingPhoto && (
            <TouchableOpacity onPress={handleRemovePhoto} hitSlop={{ top: 6, bottom: 6, left: 4, right: 4 }}>
              <Text style={[styles.quitarFoto, { color: colors.textMuted }]}>Quitar foto</Text>
            </TouchableOpacity>
          )}
          {photoBadge && <Text style={[styles.fotoNota, { color: colors.success }]}>{photoBadge}</Text>}
        </View>
      </View>

      {/* Datos que no se pueden cambiar */}
      <View style={[styles.soloLectura, { borderColor: colors.border }]}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Etiqueta>Documento</Etiqueta>
          <Text style={[styles.soloLecturaValor, { color: colors.text }]}>{perfil?.documento || '—'}</Text>
        </View>
        <View style={{ flex: 1.5, minWidth: 0 }}>
          <Etiqueta>Correo</Etiqueta>
          <Text style={[styles.soloLecturaValor, { color: colors.text }]} numberOfLines={1}>
            {perfil?.correo || '—'}
          </Text>
        </View>
      </View>

      {errorMsg && <AvisoError texto={errorMsg} style={{ marginBottom: 14 }} />}

      <View style={styles.campos}>
        <Campo etiqueta="Nombre completo" value={nombre} onChangeText={setNombre} placeholder="Tu nombre completo" />
        <Campo
          etiqueta="Celular"
          value={telefono}
          onChangeText={setTelefono}
          keyboardType="phone-pad"
          placeholder="Ej. 3001234567"
        />
        <View>
          <Text style={[styles.label, { color: colors.textSecondary }]}>Sexo</Text>
          <Segmentado opciones={SEXOS} valor={sexo} onCambio={setSexo} />
        </View>
        <View style={styles.row2}>
          <Campo
            etiqueta="Nacimiento"
            value={fechaNacimiento}
            onChangeText={(t) => setFechaNacimiento(formatBirthDate(t))}
            keyboardType="number-pad"
            maxLength={10}
            placeholder="AAAA-MM-DD"
          />
          <Campo
            etiqueta="Estatura (cm)"
            value={alturaCm}
            onChangeText={setAlturaCm}
            keyboardType="decimal-pad"
            placeholder="Ej. 172"
          />
        </View>
        <Campo
          etiqueta="Contacto de emergencia"
          value={acudiente}
          onChangeText={setAcudiente}
          placeholder="Nombre de acudiente o familiar"
        />
      </View>
    </HojaModal>
  );
};

const styles = StyleSheet.create({
  fotoFila: { flexDirection: 'row', alignItems: 'center', gap: 16 },
  avatarContainer: { width: 64, height: 64, borderRadius: 32, overflow: 'hidden' },
  avatarImg: { width: 64, height: 64, borderRadius: 32 },
  avatarFallback: { justifyContent: 'center', alignItems: 'center' },
  avatarInitial: { fontSize: 24, fontWeight: '800' },
  avatarLoadingOverlay: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  fotoAcciones: { flexDirection: 'row', gap: 8, flexWrap: 'wrap' },
  fotoBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 34,
    paddingHorizontal: 12,
    borderRadius: 17,
    borderWidth: 1,
  },
  fotoBtnTexto: { fontSize: 13, fontWeight: '700' },
  quitarFoto: { fontSize: 12, fontWeight: '700' },
  fotoNota: { fontSize: 12, fontWeight: '600' },
  soloLectura: {
    flexDirection: 'row',
    gap: 16,
    marginVertical: 18,
    paddingVertical: 12,
    borderTopWidth: 1,
    borderBottomWidth: 1,
  },
  soloLecturaValor: { fontSize: 14, marginTop: 4 },
  campos: { gap: 14 },
  label: { fontSize: 12, fontWeight: '700', marginBottom: 6 },
  row2: { flexDirection: 'row', gap: 12 },
});
